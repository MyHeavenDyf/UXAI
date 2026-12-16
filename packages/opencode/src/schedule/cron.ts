import type { ScheduleKind } from "./schedule.sql"

// Structured schedule specs. The recommended surface is day-level recurrence
// (daily / weekly / monthly) with an explicit local time of day; interval and
// cron stay available as free-form schedules for finer or custom timing. The
// 5-field cron engine below computes next-run times from the mapped expression.

export type ScheduleSpec =
  | { kind: "once"; run_at: number } // epoch ms
  | { kind: "daily"; time: string } // "09:00" local
  | { kind: "weekly"; days: number[]; time: string } // 1=周一 … 7=周日
  | { kind: "monthly"; day: number; time: string } // 1-31(短月缺该日时跳过当月)
  | { kind: "interval"; seconds: number } // free-form: every N seconds (min 60)
  | { kind: "cron"; expr: string } // free-form: 5-field cron expression

const DAY_NAMES = ["一", "二", "三", "四", "五", "六", "日"]

/** Auto-expiry windows per kind: roughly a season of runs for day-level
 *  schedules, shorter for interval polling. undefined = one-shot (no expiry). */
export function expiryFor(kind: ScheduleKind): number | undefined {
  if (kind === "daily") return 90 * 24 * 60 * 60 * 1000
  if (kind === "weekly") return 182 * 24 * 60 * 60 * 1000
  if (kind === "monthly") return 365 * 24 * 60 * 60 * 1000
  if (kind === "interval") return 30 * 24 * 60 * 60 * 1000
  if (kind === "cron") return 90 * 24 * 60 * 60 * 1000
  return undefined
}

function parseTime(time: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return undefined
  return { hour, minute, normalized: `${hour.toString().padStart(2, "0")}:${match[2]}` }
}

/** Validate explicit schedule fields; returns an error message or undefined. */
export function validateSpec(
  kind: ScheduleKind,
  fields: { time?: string; days?: number[]; day?: number; run_at?: string; seconds?: number; expr?: string },
): string | undefined {
  if (kind === "once") {
    if (!fields.run_at) return "once schedule requires run_at (ISO 8601 datetime)"
    const at = Date.parse(fields.run_at)
    if (Number.isNaN(at)) return `run_at must be an ISO 8601 datetime: ${fields.run_at}`
    if (at <= Date.now()) return `run_at must be in the future: ${fields.run_at}`
    return
  }
  if (kind === "interval") {
    if (fields.seconds === undefined) return "interval schedule requires seconds (minimum 60)"
    if (!Number.isInteger(fields.seconds) || fields.seconds < 60)
      return `interval seconds must be an integer >= 60: ${fields.seconds}`
    return
  }
  if (kind === "cron") {
    if (!fields.expr) return "cron schedule requires expr (5-field expression, local timezone)"
    try {
      if (nextRunAt(fields.expr, Date.now()) === undefined) return `Cron expression never fires: ${fields.expr}`
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
    return
  }
  if (kind === "monthly") {
    if (fields.day === undefined) return "monthly schedule requires day (1-31)"
    if (!Number.isInteger(fields.day) || fields.day < 1 || fields.day > 31)
      return `monthly day must be an integer 1-31: ${fields.day}`
  }
  if (kind === "weekly") {
    if (!fields.days || fields.days.length === 0) return "weekly schedule requires days (1=Monday … 7=Sunday)"
    if (fields.days.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
      return `weekly days must be integers 1-7: ${fields.days.join(",")}`
  }
  if (!fields.time) return `${kind} schedule requires time (HH:MM, local timezone)`
  if (!parseTime(fields.time)) return `time must be HH:MM with 00-23 hours: ${fields.time}`
}

/** Build the stored spec from validated fields. */
export function buildSpec(
  kind: ScheduleKind,
  fields: { time?: string; days?: number[]; day?: number; run_at?: string; seconds?: number; expr?: string },
): ScheduleSpec {
  if (kind === "once") return { kind, run_at: Date.parse(fields.run_at!) }
  if (kind === "interval") return { kind, seconds: fields.seconds! }
  if (kind === "cron") return { kind, expr: fields.expr!.trim() }
  const time = parseTime(fields.time!)!.normalized
  if (kind === "daily") return { kind, time }
  if (kind === "weekly") return { kind, days: [...new Set(fields.days!)].sort((a, b) => a - b), time }
  return { kind, day: fields.day!, time }
}

/** Map a spec to a 5-field cron expression (local timezone). */
function toCron(
  spec:
    | { kind: "daily"; time: string }
    | { kind: "weekly"; days: number[]; time: string }
    | { kind: "monthly"; day: number; time: string },
) {
  const { hour, minute } = parseTime(spec.time)!
  if (spec.kind === "daily") return `${minute} ${hour} * * *`
  if (spec.kind === "weekly") {
    // API uses 1=周一…7=周日; cron uses 0=Sunday (or 7). Map 7 → 0.
    const dows = spec.days.map((day) => (day === 7 ? 0 : day)).join(",")
    return `${minute} ${hour} * * ${dows}`
  }
  return `${minute} ${hour} ${spec.day} * *`
}

/** Next fire time for a spec strictly after `from`; undefined when done. */
export function nextRun(spec: ScheduleSpec, from: number): number | undefined {
  if (spec.kind === "once") return spec.run_at > from ? spec.run_at : undefined
  if (spec.kind === "interval") return from + spec.seconds * 1000
  if (spec.kind === "cron") return nextRunAt(spec.expr, from)
  return nextRunAt(toCron(spec), from)
}

/** Plain-language summary for confirmations and list output. */
export function describe(spec: ScheduleSpec): string {
  if (spec.kind === "once") return `单次 ${new Date(spec.run_at).toLocaleString()}`
  if (spec.kind === "daily") return `每天 ${spec.time}`
  if (spec.kind === "weekly") return `每周${spec.days.map((day) => DAY_NAMES[day - 1]).join("、")} ${spec.time}`
  if (spec.kind === "monthly") return `每月 ${spec.day} 号 ${spec.time}`
  if (spec.kind === "interval") return `每 ${spec.seconds} 秒`
  return `cron "${spec.expr}"`
}

// ---------------------------------------------------------------------------
// Minimal 5-field cron engine (minute hour day-of-month month day-of-week),
// evaluated in the local timezone with vixie-cron semantics: when both DOM
// and DOW are restricted, a day matches when *either* field matches. Supports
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
  // Cap the search at 400 days so never-matching expressions terminate.
  const cap = from + 400 * 24 * 60 * 60 * 1000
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
