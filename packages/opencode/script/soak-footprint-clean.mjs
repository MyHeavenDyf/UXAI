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

const UNIT_MB = { K: 1 / 1024, M: 1, G: 1024 }
// 伪影（监控选中自己的 bash -c 包装进程）约 1.1 MB；本 soak 中真实 DSH 的最小观测值为 36.7 MB，
// 故用 10 MB 作为幅度下限把两者分开（第一百零六批：原先用「必须以 M 结尾」判断，
// 但 DSH 增长到 1 GB 后 vmmap 输出变成 `1.2G`，会被整行误删）。
const MIN_DSH_MB = 10
const toMb = (value) => {
  const match = /^([0-9.]+)([KMG])$/.exec(String(value ?? "").trim())
  if (!match) return undefined
  const mb = Number(match[1]) * UNIT_MB[match[2]]
  return Number.isFinite(mb) ? mb : undefined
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
  const hostMb = columns.length >= 7 ? toMb(columns[2]) : undefined
  const dshMb = columns.length >= 7 ? toMb(columns[5]) : undefined
  const usable = hostMb !== undefined && dshMb !== undefined && Number(columns[1]) > 0 && dshMb >= MIN_DSH_MB
  if (!usable) {
    dropped.push(line)
    continue
  }
  // 归一为 MB 写出，下游判据按 `M` 解析即可（同时修掉 acceptance 把 `1.2G` 读成 1.2 的问题）。
  const normalized = [...columns]
  for (const index of [2, 3, 5, 6]) {
    const mb = toMb(columns[index])
    if (mb !== undefined) normalized[index] = `${mb.toFixed(1)}M`
  }
  kept.push(normalized.join("\t"))
}

writeFileSync(output, kept.join("\n") + "\n")
const rows = kept.length - 1
console.log(`SOAK_FOOTPRINT_CLEAN { input: "${input}", output: "${output}", kept: ${rows}, dropped: ${dropped.length} }`)
for (const line of dropped.slice(0, 5)) console.log(`  dropped: ${line}`)
if (rows <= 0) process.exit(1)
