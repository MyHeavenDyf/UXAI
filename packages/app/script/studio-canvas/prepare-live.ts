import { chromium } from "@playwright/test"
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222")
const page = browser.contexts()[0].pages().find((page) => page.url().startsWith("http://localhost:5173/"))!
const original = page.url()
await Bun.write(".artifacts/studio-canvas/live-context.json", JSON.stringify({ original }, null, 2))
await page.getByRole("button", { name: "退出画布", exact: true }).click()
await page.getByRole("tab", { name: "画布", exact: true }).waitFor({ state: "visible" })
console.log(JSON.stringify({ home: page.url(), text: (await page.locator("body").first().innerText()).slice(0, 7000),
  buttons: await page.locator("button:visible").evaluateAll((nodes) => nodes.map((node) => ({label:node.getAttribute("aria-label"),text:node.textContent?.trim()}))),
}, null, 2))
await page.screenshot({ path: ".artifacts/studio-canvas/live-home.png" })
await Bun.write(".artifacts/studio-canvas/live-context.json", JSON.stringify({ original, home: page.url() }, null, 2))
process.exit(0)
