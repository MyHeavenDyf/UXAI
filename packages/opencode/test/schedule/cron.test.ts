import { describe, expect, test } from "bun:test"
import { buildSpec, describe as describeSpec, nextRun, parse, validateSpec, nextRunAt } from "@/schedule/cron"

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()

describe("schedule.cron engine", () => {
  test("parses 5 fields and throws on anything else", () => {
    expect(parse("*/5 * * * *").minute.has(5)).toBe(true)
    expect(() => parse("0 0 * * * *")).toThrow()
    expect(() => parse("61 * * * *")).toThrow()
    expect(() => parse("* 24 * * *")).toThrow()
    expect(() => parse("* * 0 * *")).toThrow()
    expect(() => parse("* * * 13 *")).toThrow()
    expect(() => parse("* * * * 8")).toThrow()
  })

  test("supports lists, ranges and steps", () => {
    const fields = parse("1,15 9-17/2 * * 1-5")
    expect(fields.minute.has(1)).toBe(true)
    expect(fields.minute.has(15)).toBe(true)
    expect(fields.minute.has(5)).toBe(false)
    expect([...fields.hour]).toEqual([9, 11, 13, 15, 17])
  })

  test("normalizes day-of-week 7 to Sunday", () => {
    expect(parse("0 0 * * 7").dow.has(0)).toBe(true)
  })

  test("every 5 minutes fires on the next boundary", () => {
    expect(nextRunAt("*/5 * * * *", at(2026, 1, 15, 10, 7))).toBe(at(2026, 1, 15, 10, 10))
  })

  test("does not re-fire the current minute", () => {
    const from = new Date(2026, 0, 15, 10, 10, 0, 0).getTime()
    expect(nextRunAt("*/5 * * * *", from)).toBe(at(2026, 1, 15, 10, 15))
  })

  test("daily at 9 rolls to tomorrow after 9am", () => {
    expect(nextRunAt("0 9 * * *", at(2026, 1, 15, 10, 0))).toBe(at(2026, 1, 16, 9, 0))
    expect(nextRunAt("0 9 * * *", at(2026, 1, 15, 8, 0))).toBe(at(2026, 1, 15, 9, 0))
  })

  test("weekdays skip the weekend", () => {
    // 2026-01-16 is a Friday
    expect(nextRunAt("0 9 * * 1-5", at(2026, 1, 16, 10, 0))).toBe(at(2026, 1, 19, 9, 0))
  })

  test("monthly on day 1 rolls to next month", () => {
    expect(nextRunAt("30 14 1 * *", at(2026, 1, 15, 10, 0))).toBe(at(2026, 2, 1, 14, 30))
  })

  test("restricted DOM and DOW match with OR semantics (vixie)", () => {
    // "0 0 1 * 1" = 1st of month OR Monday; from Thu Jan 15 the next match is Mon Jan 19
    expect(nextRunAt("0 0 1 * 1", at(2026, 1, 15, 10, 0))).toBe(at(2026, 1, 19, 0, 0))
  })

  test("February 30th never fires", () => {
    expect(nextRunAt("0 0 30 2 *", at(2026, 1, 15, 10, 0))).toBeUndefined()
  })
})

describe("schedule.spec", () => {
  test("validateSpec requires the explicit fields per kind", () => {
    expect(validateSpec("daily", {})).toContain("requires time")
    expect(validateSpec("weekly", { time: "09:00" })).toContain("requires days")
    expect(validateSpec("weekly", { days: [1, 9], time: "09:00" })).toContain("1-7")
    expect(validateSpec("monthly", { time: "09:00" })).toContain("requires day")
    expect(validateSpec("monthly", { day: 32, time: "09:00" })).toContain("1-31")
    expect(validateSpec("once", {})).toContain("requires run_at")
    expect(validateSpec("once", { run_at: "2026-13-01T09:00:00" })).toContain("ISO 8601")
    expect(validateSpec("interval", { seconds: 30 })).toContain(">= 60")
    expect(validateSpec("cron", {})).toContain("requires expr")
    expect(validateSpec("cron", { expr: "0 0 30 2 *" })).toContain("never fires")
    expect(validateSpec("daily", { time: "25:00" })).toContain("HH:MM")
  })

  test("validateSpec accepts well-formed specs", () => {
    expect(validateSpec("daily", { time: "09:00" })).toBeUndefined()
    expect(validateSpec("weekly", { days: [1, 3, 5], time: "9:30" })).toBeUndefined()
    expect(validateSpec("monthly", { day: 15, time: "09:30" })).toBeUndefined()
    expect(validateSpec("interval", { seconds: 3600 })).toBeUndefined()
    expect(validateSpec("cron", { expr: "*/5 * * * *" })).toBeUndefined()
    expect(validateSpec("once", { run_at: new Date(Date.now() + 60000).toISOString() })).toBeUndefined()
  })

  test("buildSpec normalizes time and dedupes/sorts days", () => {
    expect(buildSpec("daily", { time: "9:05" })).toEqual({ kind: "daily", time: "09:05" })
    expect(buildSpec("weekly", { days: [5, 1, 5, 3], time: "09:00" })).toEqual({
      kind: "weekly",
      days: [1, 3, 5],
      time: "09:00",
    })
  })

  test("nextRun computes day-level recurrences", () => {
    // daily 09:00 from 2026-01-15 10:00 → next day 09:00
    expect(nextRun({ kind: "daily", time: "09:00" }, at(2026, 1, 15, 10, 0))).toBe(at(2026, 1, 16, 9, 0))
    // weekly Mon/Wed/Fri from Fri 2026-01-16 10:00 → Mon 19th 09:30
    expect(nextRun({ kind: "weekly", days: [1, 3, 5], time: "09:30" }, at(2026, 1, 16, 10, 0))).toBe(
      at(2026, 1, 19, 9, 30),
    )
    // weekly including Sunday (7) from Sat 2026-01-17 → Sun 18th
    expect(nextRun({ kind: "weekly", days: [7], time: "08:00" }, at(2026, 1, 17, 10, 0))).toBe(at(2026, 1, 18, 8, 0))
    // monthly 15th from Jan 20 → Feb 15
    expect(nextRun({ kind: "monthly", day: 15, time: "09:00" }, at(2026, 1, 20, 10, 0))).toBe(at(2026, 2, 15, 9, 0))
    // interval: from + seconds
    expect(nextRun({ kind: "interval", seconds: 3600 }, 1000)).toBe(1000 + 3600_000)
    // once: only in the future
    expect(nextRun({ kind: "once", run_at: 500 }, 1000)).toBeUndefined()
    expect(nextRun({ kind: "once", run_at: 5000 }, 1000)).toBe(5000)
  })

  test("describe renders plain-language schedules", () => {
    expect(describeSpec({ kind: "daily", time: "09:00" })).toBe("每天 09:00")
    expect(describeSpec({ kind: "weekly", days: [1, 3, 5], time: "09:00" })).toBe("每周一、三、五 09:00")
    expect(describeSpec({ kind: "weekly", days: [7], time: "08:00" })).toBe("每周日 08:00")
    expect(describeSpec({ kind: "monthly", day: 15, time: "09:30" })).toBe("每月 15 号 09:30")
    expect(describeSpec({ kind: "interval", seconds: 3600 })).toBe("每 3600 秒")
    expect(describeSpec({ kind: "cron", expr: "*/5 * * * *" })).toBe('cron "*/5 * * * *"')
    expect(describeSpec({ kind: "once", run_at: at(2026, 1, 15, 9, 0) })).toContain("单次")
  })
})
