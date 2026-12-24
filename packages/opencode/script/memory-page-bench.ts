// 记忆表格分页与搜索(服务端 MemoryStore.pageScoped)的耗时测量。
// 用法(必须在 packages/opencode 目录下运行):
//   bun run script/memory-page-bench.ts
// 输出各记忆规模下 首页 / 翻页 / 搜索有命中 / 搜索无命中 的 P50/P95,以及写入后首次读取(快照冷启动)的耗时。
import os from "node:os"
import path from "node:path"
import fs from "node:fs/promises"

// 环境变量必须在导入 src/ 之前设置(Global.Path 读取 XDG 目录)
const dir = path.join(os.tmpdir(), `opencode-memory-page-bench-${process.pid}`)
await fs.mkdir(dir, { recursive: true })
process.env["XDG_DATA_HOME"] = path.join(dir, "share")
process.env["XDG_CACHE_HOME"] = path.join(dir, "cache")
process.env["XDG_CONFIG_HOME"] = path.join(dir, "config")
process.env["XDG_STATE_HOME"] = path.join(dir, "state")
process.env["OPENCODE_DB"] = ":memory:"
process.env["OCTO_DISABLE_MEMORY"] = "1"

const { persist } = await import("../src/memory/persist")
const { MemoryStore } = await import("../src/memory/store")

const SIZES = [10, 50, 200, 500, 1000]
const ITERATIONS = 60
const TYPES = ["user", "feedback", "project", "reference"] as const

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[at] ?? 0
}
const round = (values: number[], p: number) => Math.round(percentile(values, p) * 1000) / 1000
// 返回 "P50 / P95"(毫秒)
const measure = (run: () => unknown) => {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    run()
    samples.push(performance.now() - started)
  }
  return `${round(samples, 50)} / ${round(samples, 95)}`
}

const rows: Record<string, unknown>[] = []
for (const size of SIZES) {
  const scope = persist.scopeID(`/memory-page-bench-${size}`)
  await persist.clear(scope)
  await persist.applyActions(
    scope,
    Array.from({ length: size }, (_, i) => ({
      action: "create" as const,
      type: TYPES[i % 4],
      topic: `bench_topic_${i}`,
      // 贴近真实长度:标题约 15 字、摘要约 25 字、正文约 60 字;每 4 条有一条涉及「配色」
      title: `第 ${i} 条记忆的设计约定标题`,
      content: (i % 4 === 0 ? "配色统一使用主色," : "布局保持留白,") + "内容".repeat(28),
      summary: `第 ${i} 条摘要,`.padEnd(48, "要"),
    })) as never[],
    Date.now(),
  )
  // 写入后首次读取:快照冷启动(需要解析全部记忆文件)
  const started = performance.now()
  MemoryStore.pageScoped("project", scope)
  const coldFirstReadMs = Math.round((performance.now() - started) * 100) / 100
  rows.push({
    memories: size,
    coldFirstReadMs,
    "first page p50/p95 (ms)": measure(() => MemoryStore.pageScoped("project", scope)),
    "next page p50/p95 (ms)": measure(() => MemoryStore.pageScoped("project", scope, { offset: 10 })),
    "search hit p50/p95 (ms)": measure(() => MemoryStore.pageScoped("project", scope, { q: "配色" })),
    "search miss p50/p95 (ms)": measure(() => MemoryStore.pageScoped("project", scope, { q: "不存在的关键词" })),
  })
}

console.table(rows)
await fs.rm(dir, { recursive: true, force: true })
