#!/usr/bin/env node
/**
 * Apply the predefined R-56 closure criteria to a soak's vmmap footprint series.
 *
 * R-56 (RISK_REGISTER.md):
 *   1. per-hour median of the physical footprint: last complete hour <= first
 *      complete hour * 1.2;
 *   2. DSH per-process peaks do not grow with restart order: max <= median * 1.25;
 *   3. `ps` RSS is reference only and never decides.
 *
 * Usage:
 *   node script/soak-acceptance.mjs \
 *     --footprint /tmp/soak8h-r3-footprint.tsv \
 *     [--prefix /tmp/soak8h-r3] [--required-hours 7]
 *
 * Exit codes: 0 CLOSE, 1 DOWNGRADE, 2 INSUFFICIENT (not enough complete hours).
 *
 * The footprint file is produced by `soak-monitor.sh sample` (or the ad-hoc
 * sampler used for r3) with columns:
 *   iso_time, host_pid, host_footprint, host_peak, dsh_pid, dsh_footprint, dsh_peak
 * Values carry a trailing `M` (MB).
 */
import { readFileSync } from "node:fs"

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}

const requiredHours = Number(flag("--required-hours") ?? "7")
const path = flag("--footprint") ?? `${flag("--prefix") ?? "/tmp/soak8h-r3"}-footprint.tsv`

const parseMb = (value) => {
  const parsed = Number(String(value ?? "").replace(/[^0-9.]/g, ""))
  return Number.isFinite(parsed) ? parsed : undefined
}
const median = (values) => {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

const rows = []
for (const line of readFileSync(path, "utf8").split("\n")) {
  if (!line || line.startsWith("iso_time") || line.startsWith("#")) continue
  const cells = line.split("\t")
  if (cells.length < 7) continue
  const at = Date.parse(cells[0])
  const host = parseMb(cells[2])
  const dsh = parseMb(cells[5])
  if (!Number.isFinite(at) || host === undefined) continue
  rows.push({ at, host, dsh: dsh ?? 0, dshPid: cells[4] })
}
if (rows.length === 0) {
  console.error(`soak-acceptance: no samples in ${path}`)
  process.exit(2)
}
rows.sort((a, b) => a.at - b.at)
const start = rows[0].at

// Hour buckets relative to the first sample; only buckets with >= 50 minutes of
// coverage count as complete (the current, partial hour is excluded).
const buckets = new Map()
for (const row of rows) {
  const hour = Math.floor((row.at - start) / 3_600_000)
  const list = buckets.get(hour) ?? []
  list.push(row)
  buckets.set(hour, list)
}
const hours = [...buckets.entries()]
  .map(([hour, list]) => ({
    hour,
    coverageMin: (list.at(-1).at - list[0].at) / 60_000,
    hostMedian: median(list.map((row) => row.host)),
    dshMedian: median(list.map((row) => row.dsh)),
    samples: list.length,
  }))
  .filter((entry) => entry.coverageMin >= 50)
  .sort((a, b) => a.hour - b.hour)

const first = hours[0]
const last = hours.at(-1)

// DSH per-process peaks: one peak per pid, in restart order (first sample time).
const peaks = new Map()
for (const row of rows) {
  const entry = peaks.get(row.dshPid) ?? { first: row.at, peak: 0 }
  entry.peak = Math.max(entry.peak, row.dsh)
  entry.first = Math.min(entry.first, row.at)
  peaks.set(row.dshPid, entry)
}
const dshPeaks = [...peaks.values()].sort((a, b) => a.first - b.first).map((entry) => entry.peak)
const peakMax = dshPeaks.length > 0 ? Math.max(...dshPeaks) : undefined
const peakMedian = median(dshPeaks)

const growth = first && last ? last.hostMedian / first.hostMedian : undefined
const peakGrowth = peakMax !== undefined && peakMedian ? peakMax / peakMedian : undefined

const report = {
  footprint: path,
  samples: rows.length,
  completeHours: hours.length,
  requiredHours,
  hourly: hours.map((entry) => ({
    hour: entry.hour,
    coverageMin: Math.round(entry.coverageMin),
    hostMedianMb: Number(entry.hostMedian.toFixed(1)),
    dshMedianMb: Number(entry.dshMedian.toFixed(1)),
    samples: entry.samples,
  })),
  firstHourHostMedian: first ? Number(first.hostMedian.toFixed(1)) : null,
  lastHourHostMedian: last ? Number(last.hostMedian.toFixed(1)) : null,
  hostGrowthRatio: growth ? Number(growth.toFixed(3)) : null,
  dshProcessPeaks: dshPeaks.map((value) => Number(value.toFixed(1))),
  dshPeakMedian: peakMedian ? Number(peakMedian.toFixed(1)) : null,
  dshPeakGrowthRatio: peakGrowth ? Number(peakGrowth.toFixed(3)) : null,
  criteria: {
    hourGrowthWithin20pct: growth !== undefined ? growth <= 1.2 : false,
    dshPeaksWithin25pct: peakGrowth !== undefined ? peakGrowth <= 1.25 : false,
  },
}
report.verdict = report.completeHours < requiredHours ? "INSUFFICIENT" : report.criteria.hourGrowthWithin20pct && report.criteria.dshPeaksWithin25pct ? "CLOSE" : "DOWNGRADE"

console.log(JSON.stringify(report, null, 2))
process.exit(report.verdict === "CLOSE" ? 0 : report.verdict === "DOWNGRADE" ? 1 : 2)
