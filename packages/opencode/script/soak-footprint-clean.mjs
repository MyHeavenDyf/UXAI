#!/usr/bin/env node
// Drop sampling rows that cannot be parsed by `script/soak-acceptance.mjs`.
//
// Why this exists: the acceptance script parses footprint values with
// `String(value).replace(/[^0-9.]/g, "")`, so a row whose value carries a `K`
// suffix (`1121K`) is read as **1121 MB** and would add a bogus per-process
// peak, inflating `dshPeakGrowthRatio` and can flip a CLOSE verdict into
// DOWNGRADE. Such rows come from the monitor matching its own `bash -c`
// wrapper (the wrapper's command line contains the DSH pattern) when no DSH
// child is alive at that instant.
//
// Usage (from packages/opencode):
//   node script/soak-footprint-clean.mjs <in.tsv> <out.tsv>
// Prints a one-line summary and exits 1 when no usable row remains.
import { readFileSync, writeFileSync } from "node:fs"

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error("usage: node script/soak-footprint-clean.mjs <in.tsv> <out.tsv>")
  process.exit(2)
}

const lines = readFileSync(input, "utf8").split("\n")
const kept = []
const dropped = []
for (const line of lines) {
  if (line === "" || line.startsWith("#")) continue
  const columns = line.split("\t")
  if (columns[0] === "iso_time") {
    kept.push(line)
    continue
  }
  // 7 columns; host_mb (3) and dsh_mb (6) must both be MB values.
  const usable = columns.length >= 7 && columns[2].endsWith("M") && columns[5].endsWith("M") && Number(columns[1]) > 0
  if (usable) kept.push(line)
  else dropped.push(line)
}

writeFileSync(output, kept.join("\n") + "\n")
const rows = kept.length - 1
console.log(`SOAK_FOOTPRINT_CLEAN { input: "${input}", output: "${output}", kept: ${rows}, dropped: ${dropped.length} }`)
for (const line of dropped.slice(0, 5)) console.log(`  dropped: ${line}`)
if (rows <= 0) process.exit(1)
