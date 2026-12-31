// S0 基线测量:记忆注入(前台每 step 调用)的同步耗时。
// 用法(必须在 packages/opencode 目录下运行):
//   bun run script/memory-bench.ts
// 输出各规模下 MemoryStore.system() 的 P50/P95,用于按方案 12.1 裁定 M01 范围。
import os from "node:os"
import path from "node:path"
import fs from "node:fs/promises"

// 环境变量必须在导入 src/ 之前设置(Global.Path 读取 XDG 目录)
const dir = path.join(os.tmpdir(), `opencode-memory-bench-${process.pid}`)
await fs.mkdir(dir, { recursive: true })
process.env["XDG_DATA_HOME"] = path.join(dir, "share")
process.env["XDG_CACHE_HOME"] = path.join(dir, "cache")
process.env["XDG_CONFIG_HOME"] = path.join(dir, "config")
process.env["XDG_STATE_HOME"] = path.join(dir, "state")
process.env["OPENCODE_DB"] = ":memory:"
process.env["OCTO_DISABLE_MEMORY"] = "1"

const { persist } = await import("../src/memory/persist")
const { MemoryStore } = await import("../src/memory/store")

const SIZES = [0, 10, 50, 200, 500]
const ITERATIONS = 60

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[at] ?? 0
}

const rows: Record<string, unknown>[] = []
for (const size of SIZES) {
  const scope = persist.scopeID(`/memory-bench-${size}`)
  await persist.clear(scope)
  if (size > 0) {
    const actions = Array.from({ length: size }, (_, i) => ({
      action: "create" as const,
      type: i % 4 === 0 ? "user" : i % 4 === 1 ? "feedback" : i % 4 === 2 ? "project" : "reference",
      topic: `bench_topic_${i}`,
      content: `第 ${i} 条记忆内容:` + "内容".repeat(40),
      summary: `第 ${i} 条摘要`,
    }))
    await persist.applyActions(scope, actions as never[], Date.now())
  }
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    MemoryStore.system(scope, 2000)
    samples.push(performance.now() - started)
  }
  rows.push({
    rows: size,
    p50Ms: Math.round(percentile(samples, 50) * 100) / 100,
    p95Ms: Math.round(percentile(samples, 95) * 100) / 100,
    maxMs: Math.round(Math.max(...samples) * 100) / 100,
  })
}

console.table(rows)
await fs.rm(dir, { recursive: true, force: true })
