import { chromium, expect } from "@playwright/test"
import { liveDisplay } from "./live-display"
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222")
const page = browser.contexts()[0].pages().find((page) => page.url().startsWith("http://localhost:5173/"))!
const report = await Bun.file("../../docs/testing/studio-canvas-results-2026-12-05/results.json").json() as {
  summary: { uiCases: number; localPassed: number }
}
const initial = await Bun.file(".artifacts/studio-canvas/live-performance/initial-test-board.json").json() as {
  document: { cards: unknown[] }
}
await expect(page.locator(".studio-board-name")).toContainText("[QA]")
if (await page.getByRole("button", { name: "保留服务端版本", exact: true }).isVisible()) {
  await page.getByRole("button", { name: "保留服务端版本", exact: true }).click()
  await expect(page.getByRole("button", { name: "保留服务端版本", exact: true })).toHaveCount(0)
}
await expect(page.locator(".studio-board-card")).toHaveCount(initial.document.cards.length)
const display = await liveDisplay(page)
await display("本轮可视化执行结束", `${report.summary.uiCases} 条用例涉及界面操作 · 100/300/500 节点已采样`, `${report.summary.localPassed} 项包级测试通过；完整 120 条结果见报告。模型测试未执行。`, true)
await page.screenshot({ path: "../../docs/testing/studio-canvas-results-2026-12-05/completed.png" })
process.exit(0)
