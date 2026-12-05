import { chromium } from "@playwright/test"
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222")
const page = browser.contexts()[0].pages().find((page) => page.url().startsWith("http://localhost:5173/"))
if (!page) throw new Error("Studio window not found")
console.log(JSON.stringify({ url: page.url(), title: await page.title(), text: (await page.locator("body").first().innerText()).slice(0, 10000),
  buttons: await page.locator("button").evaluateAll((nodes) => nodes.map((node) => ({ label: node.getAttribute("aria-label"), title: node.getAttribute("title"), text: node.textContent?.trim() })).filter((node) => node.label || node.title || node.text)),
}, null, 2))
await page.screenshot({ path: ".artifacts/studio-canvas/live-probe.png", fullPage: true })
process.exit(0)
