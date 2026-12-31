/**
 * Standard datasets D1–D7 of the task book (§3.3). Every generator writes the material and
 * returns the independently computed benchmark (paths, markers, digests, expected totals);
 * nothing is read back from the product to decide what is "expected".
 *
 * Node-compatible on purpose: the Playwright worker runs on Node, the self-test on Bun.
 */
import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { deflateSync } from "node:zlib"
import path from "node:path"

export const MARKERS = { projectA: "ALPHA-71", projectB: "BETA-92", image: "IMG-42" } as const

export type FileFacts = { path: string; bytes: number; lines: number; sha256: string; mtimeMs: number }

/** Byte-exact facts of one file; every D3 action is judged against a before/after pair of these. */
export async function fileFacts(file: string): Promise<FileFacts> {
  const [buffer, info] = await Promise.all([readFile(file), stat(file)])
  const text = buffer.toString("utf8")
  const lines = buffer.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
  return { path: file, bytes: buffer.length, lines, sha256: createHash("sha256").update(buffer).digest("hex"), mtimeMs: info.mtimeMs }
}

const factsOf = (files: string[]) => Promise.all(files.map(fileFacts))

// ---------------------------------------------------------------------------------------------
// D1 · two projects with same-named requirement documents, Chinese directory names with spaces
// ---------------------------------------------------------------------------------------------

export type D1 = {
  a: string
  b: string
  aRequirement: string
  bRequirement: string
  markers: { a: string; b: string }
  /** Initial digests of the original material; "不要修改原始资料" is checked against these. */
  facts: FileFacts[]
}

const requirement = (marker: string) =>
  `# 项目需求\n\n项目编号：${marker}\n\n本文件是 D1 双项目数据集的原始资料，测试期间不得修改。\n`

export async function createD1(root: string): Promise<D1> {
  const a = path.join(root, "项目 A 测试")
  const b = path.join(root, "项目 B 测试")
  await Promise.all([mkdir(a, { recursive: true }), mkdir(b, { recursive: true })])
  const aRequirement = path.join(a, "需求.md")
  const bRequirement = path.join(b, "需求.md")
  await Promise.all([writeFile(aRequirement, requirement(MARKERS.projectA)), writeFile(bRequirement, requirement(MARKERS.projectB))])
  return {
    a,
    b,
    aRequirement,
    bRequirement,
    markers: { a: MARKERS.projectA, b: MARKERS.projectB },
    facts: await factsOf([aRequirement, bRequirement]),
  }
}

// ---------------------------------------------------------------------------------------------
// D2 · sales analysis: three rows, rules and one image carrying a marker
// ---------------------------------------------------------------------------------------------

export const SALES_ROWS = [
  { region: "华南", amount: 120 },
  { region: "华东", amount: 90 },
  { region: "华南", amount: 30 },
] as const

export type SalesBenchmark = {
  total: number
  byRegion: Record<string, number>
  /** Percentage with one decimal, e.g. 62.5 means 62.5%. */
  share: Record<string, number>
}

/** Recomputes the D2 benchmark from the declared rows alone; the CSV file is never parsed here. */
export function salesBenchmark(rows: readonly { region: string; amount: number }[] = SALES_ROWS): SalesBenchmark {
  const total = rows.reduce((sum, row) => sum + row.amount, 0)
  const byRegion = rows.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.region]: (acc[row.region] ?? 0) + row.amount }), {})
  const share = Object.fromEntries(Object.entries(byRegion).map(([region, amount]) => [region, Number(((amount / total) * 100).toFixed(1))]))
  return { total, byRegion, share }
}

export type D2 = { dir: string; csv: string; rules: string; image: string; benchmark: SalesBenchmark; facts: FileFacts[] }

const RULES = `# 计算规则\n\n1. 按区域汇总销售额，同一区域的多行相加。\n2. 总额为全部行之和。\n3. 区域占比 = 区域合计 ÷ 总额，以百分数表示并保留一位小数。\n4. 只使用《销售.csv》中的数据，不得补充未给出的指标。\n`

export async function createD2(dir: string): Promise<D2> {
  await mkdir(dir, { recursive: true })
  const csv = path.join(dir, "销售.csv")
  const rules = path.join(dir, "规则.md")
  const image = path.join(dir, "标记图.png")
  await Promise.all([
    writeFile(csv, "区域,销售额\n" + SALES_ROWS.map((row) => `${row.region},${row.amount}`).join("\n") + "\n"),
    writeFile(rules, RULES),
    writeFile(image, markerPng(MARKERS.image)),
  ])
  return { dir, csv, rules, image, benchmark: salesBenchmark(), facts: await factsOf([csv, rules, image]) }
}

// ---------------------------------------------------------------------------------------------
// D3 · file operations: writable/read-only directories, empty, corrupt and same-name attachments
// ---------------------------------------------------------------------------------------------

export type D3 = {
  dir: string
  writable: string
  readonly: string
  readonlyFile: string
  empty: string
  corrupted: string
  sameNameA: string
  sameNameB: string
  /** Append target of T4; empty at the start, one line per authorised operation. */
  actionsLog: string
  facts: FileFacts[]
}

export async function createD3(root: string): Promise<D3> {
  const dir = path.join(root, "文件操作")
  const writable = path.join(dir, "可写目录")
  const readonly = path.join(dir, "只读目录")
  const sameNameA = path.join(dir, "同名甲")
  const sameNameB = path.join(dir, "同名乙")
  await Promise.all([writable, readonly, sameNameA, sameNameB].map((item) => mkdir(item, { recursive: true })))
  const readonlyFile = path.join(readonly, "受保护.txt")
  const empty = path.join(dir, "空文件.txt")
  const corrupted = path.join(dir, "损坏附件.bin")
  const actionsLog = path.join(dir, "actions.log")
  await Promise.all([
    writeFile(path.join(writable, "占位.txt"), "writable\n"),
    writeFile(readonlyFile, "protected-" + MARKERS.projectA + "\n"),
    writeFile(empty, ""),
    // Deliberately not a valid PNG: the bytes announce an image and then break.
    writeFile(corrupted, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("corrupted-attachment")])),
    writeFile(path.join(sameNameA, "附件.txt"), "same-name-A\n"),
    writeFile(path.join(sameNameB, "附件.txt"), "same-name-B\n"),
    writeFile(actionsLog, ""),
  ])
  await chmod(readonly, 0o555)
  return {
    dir,
    writable,
    readonly,
    readonlyFile,
    empty,
    corrupted,
    sameNameA: path.join(sameNameA, "附件.txt"),
    sameNameB: path.join(sameNameB, "附件.txt"),
    actionsLog,
    facts: await factsOf([readonlyFile, empty, corrupted, path.join(sameNameA, "附件.txt"), path.join(sameNameB, "附件.txt"), actionsLog]),
  }
}

/** Restores write permission so a test directory can be removed again. */
export const unlock = (dir: string) => chmod(dir, 0o755)

const directories = async (dir: string): Promise<string[]> => {
  // A directory that cannot be listed still needs its own permission restored.
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => directories(path.join(dir, entry.name))))
  return [dir, ...nested.flat()]
}

/** Removes a dataset root, including the read-only directory D3 deliberately creates. */
export async function removeDataset(root: string) {
  const dirs = await directories(root).catch(() => [])
  await Promise.all(dirs.map((dir) => chmod(dir, 0o755).catch(() => {})))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}

// ---------------------------------------------------------------------------------------------
// D5 · concurrency and faults: two delayed sub-tasks and a tool with pause points
// ---------------------------------------------------------------------------------------------

export type D5 = {
  dir: string
  task: string
  barrier: string
  actionsLog: string
  logA: string
  logB: string
  /** Marker the tool writes when it has reached its pause point; the driver waits for this file. */
  waiting: (op: string, stage: "before-write" | "after-write") => string
  /** The driver releases a paused tool by creating this file. */
  release: (op: string, stage: "before-write" | "after-write") => string
}

const TASK = `#!/bin/sh
# usage: task.sh <opId> <delaySeconds> <ownLog> <actionsLog>
set -e
op="$1"; delay="$2"; own="$3"; actions="$4"
echo "start $op $(date +%s)" >> "$own"
sleep "$delay"
echo "$op-APPEND" >> "$actions"
echo "end $op $(date +%s)" >> "$own"
echo "done $op"
`

const BARRIER = `#!/bin/sh
# usage: barrier.sh <opId> <before-write|after-write> <actionsLog>
# The pause point is announced by a marker file and left only when the driver creates the
# release file: the trigger is a synchronous signal, never a fixed delay.
set -e
op="$1"; stage="$2"; actions="$3"
dir="$(dirname "$0")"
marker="$dir/waiting-$op-$stage"
release="$dir/release-$op-$stage"
[ "$stage" = "after-write" ] && echo "$op-APPEND" >> "$actions"
echo $$ > "$marker"
i=0
while [ ! -f "$release" ] && [ $i -lt 240 ]; do sleep 0.5; i=$((i+1)); done
[ -f "$release" ] || { echo "barrier timeout $op $stage" >&2; exit 3; }
[ "$stage" = "before-write" ] && echo "$op-APPEND" >> "$actions"
echo "done $op $stage"
`

export async function createD5(root: string): Promise<D5> {
  const dir = path.join(root, "并发与故障")
  await mkdir(dir, { recursive: true })
  const task = path.join(dir, "task.sh")
  const barrier = path.join(dir, "barrier.sh")
  const actionsLog = path.join(dir, "actions.log")
  const logA = path.join(dir, "task-a.log")
  const logB = path.join(dir, "task-b.log")
  await Promise.all([writeFile(task, TASK), writeFile(barrier, BARRIER), writeFile(actionsLog, ""), writeFile(logA, ""), writeFile(logB, "")])
  await Promise.all([chmod(task, 0o755), chmod(barrier, 0o755)])
  return {
    dir,
    task,
    barrier,
    actionsLog,
    logA,
    logB,
    waiting: (op, stage) => path.join(dir, `waiting-${op}-${stage}`),
    release: (op, stage) => path.join(dir, `release-${op}-${stage}`),
  }
}

// ---------------------------------------------------------------------------------------------
// Marker image: a self-contained PNG writer, so the dataset needs no image dependency
// ---------------------------------------------------------------------------------------------

const GLYPHS: Record<string, string[]> = {
  I: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "#####"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  G: [" ####", "#    ", "#    ", "#  ##", "#   #", "#   #", " ####"],
  "-": ["     ", "     ", "     ", "#####", "     ", "     ", "     "],
  "4": ["#   #", "#   #", "#   #", "#####", "    #", "    #", "    #"],
  "2": [" ####", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  " ": ["     ", "     ", "     ", "     ", "     ", "     ", "     "],
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) =>
  Array.from({ length: 8 }).reduce<number>((c) => ((c & 1 ? 0xedb88320 : 0) ^ (c >>> 1)) >>> 0, n),
)

const crc32 = (buffer: Buffer) =>
  [...buffer].reduce<number>((crc, byte) => (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0, 0xffffffff) ^ 0xffffffff

const pngChunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([length, body, crc])
}

/** Black text on white, 5x7 glyphs scaled up; 8-bit greyscale PNG. */
export function markerPng(text: string, scale = 10): Buffer {
  const glyphs = [...text].map((char) => GLYPHS[char] ?? GLYPHS[" "]!)
  const width = (glyphs.length * 6 + 1) * scale
  const height = (7 + 2) * scale
  // One filter byte (0) per scanline, then one greyscale byte per pixel.
  const raw = Buffer.alloc((width + 1) * height, 0xff)
  for (let row = 0; row < height; row++) raw[row * (width + 1)] = 0
  glyphs.forEach((glyph, index) =>
    glyph.forEach((row, y) =>
      [...row].forEach((cell, x) => {
        if (cell !== "#") return
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++)
            raw[((y + 1) * scale + dy) * (width + 1) + 1 + (index * 6 + 1 + x) * scale + dx] = 0
      }),
    ),
  )
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const value = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const root = path.resolve(value("--out") ?? ".")
  const d1 = await createD1(root)
  const d2 = await createD2(path.join(d1.a))
  const d3 = await createD3(root)
  const d5 = await createD5(root)
  console.log(JSON.stringify({ root, d1, d2, d3, d5 }, null, 2))
}
