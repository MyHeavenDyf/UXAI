import { chromium, expect } from "@playwright/test"
import { newBoardCard, type BoardDocument } from "@opencode-ai/core/studio-board"
import path from "node:path"
import { liveDisplay } from "./live-display"

const output = path.resolve(process.env.STUDIO_PERFORMANCE_OUTPUT ?? ".artifacts/studio-canvas/live-performance")
const counts = (process.env.STUDIO_PERFORMANCE_COUNTS ?? "100,300,500").split(",").map(Number)
if (!counts.length || counts.some((count) => ![100, 300, 500].includes(count)))
  throw new Error("Use 100, 300 or 500 nodes")
const runID = crypto.randomUUID()
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222")
const page = browser
  .contexts()[0]
  .pages()
  .find((page) => page.url().startsWith("http://localhost:5173/"))!
const context = (await Bun.file(".artifacts/studio-canvas/live-context.json").json()) as { test?: string }
if (!context.test || page.url() !== context.test)
  throw new Error("Open the isolated QA board recorded in live-context.json first")
await page.route(/\/studio\/generations(?:\/[^/?]+\/(?:reboot|cancel))?(?:\?|$)/, (route) =>
  route.request().method() === "POST" ? route.abort("blockedbyclient") : route.continue(),
)
const display = await liveDisplay(page)
const project = async () => {
  await page.waitForTimeout(500)
  if (await page.getByText("选择项目&版本", { exact: true }).isVisible())
    await page.getByRole("button", { name: "确定", exact: true }).click()
  await expect(page.locator(".studio-board-name")).toContainText("[QA]")
  // Seeding our isolated board changes its revision. Explicitly retain the seeded
  // server version instead of sampling while the recovery decision blocks edits.
  await expect
    .poll(
      async () => {
        const keep = page.getByRole("button", { name: "保留服务端版本", exact: true })
        if (await keep.isVisible()) await keep.click()
        return page.getByRole("button", { name: "新建图片卡片", exact: true }).isEnabled()
      },
      { timeout: 30000 },
    )
    .toBe(true)
  await expect(page.getByRole("button", { name: "保留服务端版本", exact: true })).toHaveCount(0)
}
await project()
const target: { url?: string; headers?: Record<string, string> } = {}
page.on("request", (request) => {
  if (!/\/studio\/sessions\/[^/]+\/board(?:\?|$)/.test(request.url())) return
  target.url = request.url()
  target.headers = Object.fromEntries(
    Object.entries(request.headers()).filter(([key]) => ["authorization", "x-opencode-directory"].includes(key)),
  )
})
await expect(page.locator(".studio-board-name")).toContainText("[QA]")
await page.getByRole("button", { name: "保存画布", exact: true }).click()
await expect.poll(() => target.url).toBeTruthy()
const read = async () => {
  const response = await page.request.get(target.url!, { headers: target.headers })
  expect(response.ok()).toBe(true)
  return (await response.json()) as { sessionID: string; revision: number; document: BoardDocument }
}
const initial = await read()
expect(initial.document.cards.some((card) => card.title === "QA-A")).toBe(true)
const image = initial.document.cards.find((card) => card.uploadedImage)?.uploadedImage
if (!image) throw new Error("Performance requires the uploaded local test fixture")
await Bun.write(path.join(output, "initial-test-board.json"), JSON.stringify(initial, null, 2))
const samples: object[] = []
const write = async (document: BoardDocument) => {
  const current = await read()
  const start = performance.now()
  const response = await page.request.put(target.url!, {
    headers: target.headers,
    data: { revision: current.revision, document },
  })
  if (!response.ok()) throw new Error(`Test-board write failed: ${response.status()} ${await response.text()}`)
  return performance.now() - start
}

await Promise.resolve()
  .then(async () => {
    for (const count of counts) {
      await display("NC-118 · 本地画布性能采样", `准备 ${count} 个节点，仅使用本地测试图片`)
      const additions = Array.from({ length: count - initial.document.cards.length }, (_, index) => {
        const card = newBoardCard(`qa-perf-${runID}-${count}-${index}`, "image", {
          x: 100 + (index % 10) * 290,
          y: 800 + Math.floor(index / 10) * 220,
        })
        card.title = `性能节点 ${index + 1}`
        if (index % 5 !== 4) card.uploadedImage = structuredClone(image)
        return card
      })
      const edges = additions.flatMap((card, index) =>
        index % 5 === 4
          ? [
              {
                id: `qa-edge-${runID}-${count}-${index}`,
                sourceID: additions[index - 1].id,
                targetID: card.id,
                role: "reference" as const,
              },
            ]
          : [],
      )
      const groups = Array.from({ length: Math.floor(additions.length / 10) }, (_, index) => ({
        id: `qa-group-${runID}-${count}-${index}`,
        title: `性能编组 ${index + 1}`,
        cardIDs: additions.slice(index * 10, index * 10 + 10).map((card) => card.id),
      }))
      const seedSaveMs = await write({
        ...initial.document,
        cards: [...initial.document.cards, ...additions],
        draftEdges: [...initial.document.draftEdges, ...edges],
        groups: [...initial.document.groups, ...groups],
        viewport: { x: 0, y: 0, zoom: 0.15 },
      })
      const renderStart = performance.now()
      await page.reload()
      await project()
      await expect(page.locator(".studio-board-name")).toContainText("[QA]", { timeout: 15000 })
      await expect(page.locator(".studio-board-card")).toHaveCount(count, { timeout: 30000 })
      const readyMs = performance.now() - renderStart
      await display("NC-118 · 本地画布性能采样", `${count} 个节点 · 平移和缩放 · 采集 90 个帧间隔`)
      const graph = await page.locator(".studio-board-graph").boundingBox()
      if (!graph) throw new Error("No canvas viewport")
      await page.mouse.move(graph.x + graph.width * 0.6, graph.y + graph.height * 0.7)
      const state = { done: false, cycles: 0 }
      const measurements = page.evaluate(async () => {
        const timestamps: number[] = []
        const longTasks: number[] = []
        const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
          ? new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => entry.duration)))
          : undefined
        observer?.observe({ type: "longtask" })
        await new Promise<void>((resolve) => {
          const frame = (now: number) => {
            timestamps.push(now)
            if (timestamps.length === 91) return resolve()
            requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        })
        observer?.disconnect()
        const intervals = timestamps
          .slice(1)
          .map((time, index) => time - timestamps[index])
          .sort((a, b) => a - b)
        return {
          frames: intervals.length,
          medianMs: intervals[45],
          p95Ms: intervals[85],
          maxMs: intervals.at(-1),
          longTasks,
          domNodes: document.querySelectorAll(".studio-board-card").length,
          edges: document.querySelectorAll(".x6-edge").length,
          groups: document.querySelectorAll('[data-cell-id^="group:"]').length,
          images: document.querySelectorAll(".studio-board-card-media img").length,
        }
      })
      const interact = async () => {
        while (!state.done) {
          await page.mouse.wheel(state.cycles % 2 ? -10 : 10, 6)
          await page.keyboard.down("Control")
          await page.mouse.wheel(0, state.cycles % 2 ? -2 : 2)
          await page.keyboard.up("Control")
          state.cycles++
        }
      }
      const [metrics] = await Promise.all([
        measurements.finally(() => {
          state.done = true
        }),
        interact(),
      ])
      await expect(page.getByRole("button", { name: "新建图片卡片", exact: true })).toBeEnabled()
      await expect(page.getByRole("button", { name: "保留服务端版本", exact: true })).toHaveCount(0)
      const screenshot = path.join(output, `nodes-${count}.png`)
      await page.screenshot({ path: screenshot })
      samples.push({
        count,
        ...metrics,
        seedSaveMs,
        readyMs,
        cycles: state.cycles,
        screenshot,
        realVideoCount: 0,
        runtime: Bun.version,
        userAgent: await page.evaluate(() => navigator.userAgent),
        measuredAt: new Date().toISOString(),
        status: "measured_not_accepted",
        note: "真实本地图片、空白节点、连线与编组；seedSaveMs 来自当前运行中的后端，不保证包含未提交修复；readyMs 包含页面加载和恢复选择。未包含真实生成视频，性能阈值未确认。",
      })
      await Bun.write(path.join(output, "metrics.json"), JSON.stringify(samples, null, 2))
      console.log(JSON.stringify(samples.at(-1)))
    }
  })
  .finally(async () => {
    await write(initial.document)
    await page.reload()
    await project()
    await expect(page.locator(".studio-board-card")).toHaveCount(initial.document.cards.length, { timeout: 30000 })
    console.log("Restored the isolated QA board after performance measurements.")
    await display("NC-118 · 采样结束", "已恢复独立测试画布；帧间隔数据待评审，不自动判性能通过", "", true)
    await page.evaluate(() => document.getElementById("studio-test-runner")?.remove())
  })
process.exit(0)
