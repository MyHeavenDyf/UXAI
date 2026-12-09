import type { ScheduleKind } from "./schedule.sql"

// Minimal 5-field cron parser (minute hour day-of-month month day-of-week),
// evaluated in the local timezone with vixie-cron semantics: when both DOM and
// DOW are restricted, a day matches when *either* field matches. Supports
// `*`, `*/n`, `a`, `a-b`, `a-b/n` and comma lists. Names (MON/JAN), `L`/`W`/`?`
// and seconds are intentionally not supported.

const RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const

export type Fields = {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domRestricted: boolean
  dowRestricted: boolean
}

function allValues(min: number, max: number) {
  return new Set(Array.from({ length: max - min + 1 }, (_, i) => i + min))
}

function fieldValues(field: string, index: number) {
  const [min, max] = RANGES[index]
  if (field === "*") return { values: allValues(min, max), restricted: false }
  const values = new Set<number>()
  for (const part of field.split(",")) {
    const [range, stepRaw] = part.split("/")
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron step: ${part}`)
    const bounds = range === "*" ? [min, max] : range.split("-").map(Number)
    if (bounds.length === 1) bounds.push(bounds[0])
    const lo = bounds[0]
    const hi = bounds[1]
    if (
      bounds.length !== 2 ||
      !Number.isInteger(lo) ||
      !Number.isInteger(hi) ||
      lo < min ||
      hi > max ||
      lo > hi
    )
      throw new Error(`Invalid cron range: ${part} (allowed ${min}-${max})`)
    for (let value = lo; value <= hi; value += step) values.add(index === 4 && value === 7 ? 0 : value)
  }
  if (values.size === 0) throw new Error(`Empty cron field: ${field}`)
  return { values, restricted: true }
}

export function parse(expr: string): Fields {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error(`Cron expression must have 5 fields: ${expr}`)
  const parsed = fields.map((field, index) => fieldValues(field, index))
  return {
    minute: parsed[0].values,
    hour: parsed[1].values,
    dom: parsed[2].values,
    month: parsed[3].values,
    dow: parsed[4].values,
    domRestricted: parsed[2].restricted,
    dowRestricted: parsed[4].restricted,
  }
}

function dayMatches(cron: Fields, date: Date) {
  const domOk = cron.dom.has(date.getDate())
  const dowOk = cron.dow.has(date.getDay())
  if (cron.domRestricted && cron.dowRestricted) return domOk || dowOk
  if (cron.domRestricted) return domOk
  if (cron.dowRestricted) return dowOk
  return true
}

/** Epoch ms of the next match strictly after `from`; undefined when the
 *  expression can never match again (e.g. `0 0 30 2 *`). */
export function nextRunAt(expr: string, from: number): number | undefined {
  const cron = parse(expr)
  // Earliest possible match: the first minute boundary strictly after `from`.
  const date = new Date(Math.floor(from / 60000) * 60000 + 60000)
  // Cap the search at 366 days so never-matching expressions terminate.
  const cap = from + 366 * 24 * 60 * 60 * 1000
  while (date.getTime() <= cap) {
    if (!cron.month.has(date.getMonth() + 1)) {
      date.setDate(1)
      date.setMonth(date.getMonth() + 1)
      continue
    }
    if (!dayMatches(cron, date)) {
      date.setDate(date.getDate() + 1)
      date.setHours(0, 0, 0, 0)
      continue
    }
    if (!cron.hour.has(date.getHours())) {
      date.setHours(date.getHours() + 1, 0, 0, 0)
      continue
    }
    if (!cron.minute.has(date.getMinutes())) {
      date.setMinutes(date.getMinutes() + 1, 0, 0)
      continue
    }
    return date.getTime()
  }
  return undefined
}

/** Next fire time for any schedule kind, strictly after `from`. */
export function next(kind: ScheduleKind, schedule: string, from: number): number | undefined {
  if (kind === "once") {
    const at = Number(schedule)
    return Number.isFinite(at) && at > from ? at : undefined
  }
  if (kind === "interval") {
    const seconds = Number(schedule)
    if (!Number.isInteger(seconds) || seconds < 1) throw new Error(`Invalid interval seconds: ${schedule}`)
    return from + seconds * 1000
  }
  return nextRunAt(schedule, from)
}

/** Validate a schedule spec at creation time; returns an error message or undefined. */
export function validateSpec(kind: ScheduleKind, schedule: string): string | undefined {
  if (kind === "once") {
    const at = Number(schedule)
    if (!Number.isFinite(at) || at <= Date.now()) return `One-shot schedule must be a future epoch-ms timestamp: ${schedule}`
    return
  }
  if (kind === "interval") {
    const seconds = Number(schedule)
    if (!Number.isInteger(seconds) || seconds < 60) return `Interval must be integer seconds >= 60: ${schedule}`
    return
  }
  if (!nextRunAt(schedule, Date.now())) return `Cron expression never fires: ${schedule}`
}

const pad = (value: number) => value.toString().padStart(2, "0")

/** Human-readable summary used for confirmations and tool output. */
export function describe(expr: string): string {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return `cron "${expr}"`
  const minute = fields[0]
  const hour = fields[1]
  const dom = fields[2]
  const month = fields[3]
  const dow = fields[4]
  if (minute.startsWith("*/") && hour === "*" && dom === "*" && month === "*" && dow === "*")
    return `every ${Number(minute.slice(2))} minutes`
  if (hour.startsWith("*/") && dom === "*" && month === "*" && dow === "*" && /^\d+$/.test(minute))
    return `every ${Number(hour.slice(2))} hours at :${pad(Number(minute))}`
  if (dom === "*" && month === "*" && /^\d+$/.test(minute) && /^\d+$/.test(hour)) {
    if (dow === "1-5") return `weekdays at ${Number(hour)}:${pad(Number(minute))}`
    if (dow === "0,6" || dow === "6,0") return `weekends at ${Number(hour)}:${pad(Number(minute))}`
    if (dow === "*") return `daily at ${Number(hour)}:${pad(Number(minute))}`
  }
  return `cron "${expr}"`
}

export function describeSchedule(kind: ScheduleKind, schedule: string) {
  if (kind === "once") return `once at ${new Date(Number(schedule)).toLocaleString()}`
  if (kind === "interval") return `every ${Number(schedule)} seconds`
  return describe(schedule)
}
