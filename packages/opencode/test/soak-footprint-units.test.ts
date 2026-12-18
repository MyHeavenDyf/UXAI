import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PKG = new URL("..", import.meta.url).pathname
const CLEAN = join(PKG, "script/soak-footprint-clean.mjs")
const ACCEPT = join(PKG, "script/soak-acceptance.mjs")
const HEADER = "iso_time\thost_pid\thost_mb\thost_peak_mb\tdsh_pid\tdsh_mb\tdsh_peak_mb"

function clean(rows: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "soak-units-"))
  const input = join(dir, "in.tsv")
  const output = join(dir, "out.tsv")
  writeFileSync(input, [HEADER, ...rows].join("\n") + "\n")
  const run = spawnSync("node", [CLEAN, input, output], { encoding: "utf8" })
  expect(run.status).toBe(0)
  return { output, summary: run.stdout }
}

test("keeps G-suffixed rows and normalizes them to MB", () => {
  const { output, summary } = clean([
    "2026-12-18T17:00:00Z\t84876\t358.8M\t702.1M\t72007\t1.2G\t1.3G",
  ])
  expect(summary).toContain("kept: 1")
  const [, row] = readFileSync(output, "utf8").trim().split("\n")
  const cells = row.split("\t")
  // 1.2G → 1228.8M；1.3G → 1331.2M（保留一位小数）
  expect(cells[5]).toBe("1228.8M")
  expect(cells[6]).toBe("1331.2M")
  expect(cells[2]).toBe("358.8M")
})

test("drops wrapper-shell artifacts by magnitude, not by unit", () => {
  const { output, summary } = clean([
    "2026-12-18T17:00:00Z\t84876\t358.8M\t702.1M\t90871\t1121K\t1121K",
    "2026-12-18T17:01:00Z\t84876\t358.8M\t702.1M\t72007\t1.1G\t1.1G",
  ])
  expect(summary).toContain("kept: 1")
  expect(summary).toContain("dropped: 1")
  const lines = readFileSync(output, "utf8").trim().split("\n")
  expect(lines).toHaveLength(2)
  expect(lines[1].split("\t")[4]).toBe("72007")
})

test("acceptance reads G values as MB, not as bare numbers", () => {
  const dir = mkdtempSync(join(tmpdir(), "soak-accept-"))
  const footprint = join(dir, "fp.tsv")
  const log = join(dir, "soak.log")
  // 60 samples across one full hour, DSH always 1.2G (raw, uncleaned on purpose).
  const rows: string[] = []
  for (let minute = 0; minute < 60; minute += 1) {
    const stamp = `2026-12-18T17:${String(minute).padStart(2, "0")}:00Z`
    rows.push(`${stamp}\t84876\t358.8M\t702.1M\t72007\t1.2G\t1.3G`)
  }
  writeFileSync(footprint, [HEADER, ...rows].join("\n") + "\n")
  writeFileSync(log, 'START_LATENCY_MS {"median":1500}\nSOAK {"minutes":480,"turns":10,"failures":0,"restarts":1,"peakRssKb":1}\n')
  const run = spawnSync("node", [ACCEPT, "--footprint", footprint, "--log", log, "--required-hours", "7"], { encoding: "utf8" })
  const report = JSON.parse(run.stdout)
  expect(report.hourly[0].dshMedianMb).toBeCloseTo(1228.8, 1)
  // 旧实现会把 `1.2G` 读成 1.2 MB
  expect(report.hourly[0].dshMedianMb).toBeGreaterThan(1000)
})
