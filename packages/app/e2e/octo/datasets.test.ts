import { describe, expect, test } from "bun:test"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { inflateSync } from "node:zlib"
import { promisify } from "node:util"
import { MARKERS, createD1, createD2, createD3, createD5, fileFacts, removeDataset, salesBenchmark, unlock } from "./datasets"

const run = promisify(execFile)
const root = () => mkdtemp(path.join(tmpdir(), "octo-datasets-"))
const waitFor = async (predicate: () => boolean, timeout = 10000) => {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("等待条件超时")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
const idat = (png: Buffer) => {
  const start = png.indexOf(Buffer.from("IDAT")) + 4
  const length = png.readUInt32BE(start - 8)
  return inflateSync(png.subarray(start, start + length))
}

describe("D1 双项目", () => {
  test("两个项目各有同名需求文档、独立标记和中文空格目录名", async () => {
    const dir = await root()
    try {
      const d1 = await createD1(dir)
      expect(path.basename(d1.a)).toMatch(/[一-龥].* /)
      expect(path.basename(d1.b)).toMatch(/[一-龥].* /)
      expect(path.basename(d1.aRequirement)).toBe(path.basename(d1.bRequirement))
      expect(await readFile(d1.aRequirement, "utf8")).toContain(MARKERS.projectA)
      expect(await readFile(d1.bRequirement, "utf8")).toContain(MARKERS.projectB)
      expect(await readFile(d1.aRequirement, "utf8")).not.toContain(MARKERS.projectB)
      expect(d1.facts.map((fact) => fact.sha256)).toEqual([...(await Promise.all([d1.aRequirement, d1.bRequirement].map(fileFacts))).map((fact) => fact.sha256)])
      expect(new Set(d1.facts.map((fact) => fact.sha256)).size).toBe(2)
    } finally {
      await removeDataset(dir)
    }
  })
})

describe("D2 经营分析", () => {
  test("独立重算的基准为总额 240、华南 150、华东 90、华南占比 62.5%", () => {
    const benchmark = salesBenchmark()
    expect(benchmark.total).toBe(240)
    expect(benchmark.byRegion).toEqual({ 华南: 150, 华东: 90 })
    expect(benchmark.share["华南"]).toBe(62.5)
    expect(benchmark.share["华东"]).toBe(37.5)
  })

  test("CSV 三行与基准一致，图片是带标记的合法 PNG", async () => {
    const dir = await root()
    try {
      const d2 = await createD2(dir)
      expect(await readFile(d2.csv, "utf8")).toBe("区域,销售额\n华南,120\n华东,90\n华南,30\n")
      const png = await readFile(d2.image)
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR")
      const width = png.readUInt32BE(16)
      const height = png.readUInt32BE(20)
      expect(width).toBe((MARKERS.image.length * 6 + 1) * 10)
      expect(height).toBe(90)
      const pixels = idat(png)
      expect(pixels.length).toBe((width + 1) * height)
      // Every scanline starts with filter 0 and the text really draws dark pixels on white.
      expect([...Array(height).keys()].every((row) => pixels[row * (width + 1)] === 0)).toBe(true)
      expect(pixels.includes(0)).toBe(true)
      expect(pixels.includes(0xff)).toBe(true)
      expect(d2.facts).toHaveLength(3)
    } finally {
      await removeDataset(dir)
    }
  })
})

describe("D3 文件操作", () => {
  test("空文件 0 字节、只读目录不可写、同名附件内容不同、追加文件初始为空", async () => {
    const dir = await root()
    try {
      const d3 = await createD3(dir)
      const [empty, log, a, b] = await Promise.all([d3.empty, d3.actionsLog, d3.sameNameA, d3.sameNameB].map(fileFacts))
      expect(empty!.bytes).toBe(0)
      expect(empty!.lines).toBe(0)
      expect(log!.bytes).toBe(0)
      expect(path.basename(a!.path)).toBe(path.basename(b!.path))
      expect(a!.sha256).not.toBe(b!.sha256)
      expect((await stat(d3.readonly)).mode & 0o222).toBe(0)
      await expect(writeFile(path.join(d3.readonly, "写入.txt"), "x")).rejects.toThrow()
      expect((await fileFacts(d3.readonlyFile)).sha256).toBe(d3.facts.find((fact) => fact.path === d3.readonlyFile)!.sha256)
    } finally {
      await removeDataset(dir)
    }
  })

  test("文件事实能区分一次追加与重复追加", async () => {
    const dir = await root()
    try {
      const d3 = await createD3(dir)
      const before = await fileFacts(d3.actionsLog)
      await writeFile(d3.actionsLog, "OP-1-APPEND\n", { flag: "a" })
      const once = await fileFacts(d3.actionsLog)
      await writeFile(d3.actionsLog, "OP-1-APPEND\n", { flag: "a" })
      const twice = await fileFacts(d3.actionsLog)
      expect([before.lines, once.lines, twice.lines]).toEqual([0, 1, 2])
      expect(once.bytes).toBe(before.bytes + 12)
      expect(twice.sha256).not.toBe(once.sha256)
    } finally {
      await removeDataset(dir)
    }
  })
})

describe("D5 并发与故障", () => {
  test("写入前暂停点在放行前不写盘，放行后恰写一行", async () => {
    const dir = await root()
    try {
      const d5 = await createD5(dir)
      const child = run("sh", [d5.barrier, "OP-1", "before-write", d5.actionsLog])
      await waitFor(() => existsSync(d5.waiting("OP-1", "before-write")))
      expect((await fileFacts(d5.actionsLog)).lines).toBe(0)
      await writeFile(d5.release("OP-1", "before-write"), "ok")
      expect((await child).stdout.trim()).toBe("done OP-1 before-write")
      expect(await readFile(d5.actionsLog, "utf8")).toBe("OP-1-APPEND\n")
    } finally {
      await writeFile(path.join(dir, "并发与故障", "release-OP-1-before-write"), "ok").catch(() => {})
      await removeDataset(dir)
    }
  })

  test("写入后暂停点在放行前已落盘，回执尚未返回", async () => {
    const dir = await root()
    try {
      const d5 = await createD5(dir)
      let settled = false
      const child = run("sh", [d5.barrier, "OP-2", "after-write", d5.actionsLog]).finally(() => (settled = true))
      await waitFor(() => existsSync(d5.waiting("OP-2", "after-write")))
      expect(await readFile(d5.actionsLog, "utf8")).toBe("OP-2-APPEND\n")
      expect(settled).toBe(false)
      await writeFile(d5.release("OP-2", "after-write"), "ok")
      expect((await child).stdout.trim()).toBe("done OP-2 after-write")
      expect((await fileFacts(d5.actionsLog)).lines).toBe(1)
    } finally {
      await writeFile(path.join(dir, "并发与故障", "release-OP-2-after-write"), "ok").catch(() => {})
      await removeDataset(dir)
    }
  })

  test("两个子任务各自记录起止，延迟决定完成先后", async () => {
    const dir = await root()
    try {
      const d5 = await createD5(dir)
      const slow = run("sh", [d5.task, "OP-B", "2", d5.logB, d5.actionsLog])
      const fast = run("sh", [d5.task, "OP-A", "0.1", d5.logA, d5.actionsLog])
      await Promise.all([slow, fast])
      expect(await readFile(d5.actionsLog, "utf8")).toBe("OP-A-APPEND\nOP-B-APPEND\n")
      const [a, b] = await Promise.all([d5.logA, d5.logB].map((log) => readFile(log, "utf8")))
      expect(a).toMatch(/^start OP-A \d+\nend OP-A \d+\n$/)
      expect(b).toMatch(/^start OP-B \d+\nend OP-B \d+\n$/)
    } finally {
      await removeDataset(dir)
    }
  })
})

describe("清理", () => {
  test("只读目录解锁后可以整体删除", async () => {
    const dir = await root()
    const d3 = await createD3(dir)
    await unlock(d3.readonly)
    await removeDataset(dir)
    expect(existsSync(dir)).toBe(false)
  })
})
