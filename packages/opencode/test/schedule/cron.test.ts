import { describe, expect, test } from "bun:test"
import { describe as describeCron, nextRunAt, parse, validateSpec } from "@/schedule/cron"

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime()

describe("schedule.cron", () => {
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
    expect(fields.dow.has(7)).toBe(false)
  })

  test("normalizes day-of-week 7 to Sunday", () => {
    expect(parse("0 0 * * 7").dow.has(0)).toBe(true)
  })

  test("every 5 minutes fires on the next boundary", () => {
    const from = at(2026, 1, 15, 10, 7)
    expect(nextRunAt("*/5 * * * *", from)).toBe(at(2026, 1, 15, 10, 10))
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

  test("validateSpec rejects bad specs", () => {
    expect(validateSpec("interval", "30")).toContain(">= 60")
    expect(validateSpec("interval", "abc")).toBeDefined()
    expect(validateSpec("once", String(Date.now() - 1000))).toContain("future")
    expect(validateSpec("cron", "0 0 30 2 *")).toContain("never fires")
    expect(validateSpec("cron", "*/5 * * * *")).toBeUndefined()
    expect(validateSpec("interval", "3600")).toBeUndefined()
  })

  test("describe renders plain-language schedules", () => {
    expect(describeCron("*/5 * * * *")).toBe("every 5 minutes")
    expect(describeCron("0 9 * * 1-5")).toBe("weekdays at 9:00")
    expect(describeCron("0 9 * * *")).toBe("daily at 9:00")
    expect(describeCron("30 14 1 * *")).toBe('cron "30 14 1 * *"')
  })
})
