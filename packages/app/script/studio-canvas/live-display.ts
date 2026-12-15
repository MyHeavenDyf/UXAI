import type { Page } from "@playwright/test"

// A temporary test overlay. It lives only in this browser session, never in app code.
export async function liveDisplay(page: Page) {
  const mount = () => {
    const install = () => {
      if (document.getElementById("studio-test-runner")) return
      const host = document.createElement("aside")
      host.id = "studio-test-runner"
      host.style.cssText = "position:fixed;right:24px;top:96px;z-index:2147483647;pointer-events:none"
      const root = host.attachShadow({ mode: "open" })
      root.innerHTML = `<style>
        section{box-sizing:border-box;width:350px;padding:14px 16px;border:1px solid #6d9aff;border-radius:12px;background:#12213bef;color:#fff;font:14px/1.5 system-ui;box-shadow:0 8px 24px #0003}
        strong{display:block;color:#9cc2ff;font-size:12px} p{margin:6px 0;overflow-wrap:anywhere}small{display:block;color:#b9c9df}
        button{pointer-events:auto;margin:8px 8px 0 0;border:1px solid #7891b7;border-radius:6px;padding:4px 12px;background:#243d61;color:white;cursor:pointer}
      </style><section><strong>Studio · 本地可视化测试</strong><p data-title>正在准备</p><small data-step>不调用模型服务</small><small data-result></small><button data-pause>暂停</button><button data-stop>结束本轮</button></section>`
      document.documentElement.append(host)
      root.querySelector("[data-pause]")!.addEventListener("click", (event) => {
        document.documentElement.dataset.studioTestPaused = document.documentElement.dataset.studioTestPaused === "true" ? "false" : "true"
        ;(event.currentTarget as HTMLButtonElement).textContent = document.documentElement.dataset.studioTestPaused === "true" ? "继续" : "暂停"
      })
      root.querySelector("[data-stop]")!.addEventListener("click", () => {
        document.documentElement.dataset.studioTestStopped = "true"
        document.documentElement.dataset.studioTestPaused = "false"
        root.querySelector("[data-step]")!.textContent = "将在当前用例结束后停止"
      })
      const pointer = document.createElement("div")
      pointer.style.cssText = "position:fixed;width:28px;height:28px;margin:-14px;border:3px solid #ff7942;border-radius:50%;z-index:2147483646;pointer-events:none;opacity:0;transition:opacity .2s"
      document.documentElement.append(pointer)
      document.addEventListener("pointermove", (event) => {
        pointer.style.left = `${event.clientX}px`
        pointer.style.top = `${event.clientY}px`
      }, true)
      document.addEventListener("pointerdown", () => { pointer.style.opacity = "1" }, true)
      document.addEventListener("pointerup", () => { pointer.style.opacity = "0.35" }, true)
    }
    if (document.readyState === "loading") return document.addEventListener("DOMContentLoaded", install, { once: true })
    install()
  }
  await page.addInitScript(mount)
  await page.evaluate(mount)
  await page.bringToFront()
  const update = async (title: string, step: string, result = "", done = false) => {
    await page.waitForFunction(() => document.documentElement.dataset.studioTestPaused !== "true", undefined, { timeout: 0 })
    if (await page.evaluate(() => document.documentElement.dataset.studioTestStopped === "true")) throw new Error("用户结束了可视化测试")
    await page.evaluate(({ title, step, result, done }) => {
      const root = document.getElementById("studio-test-runner")?.shadowRoot
      if (!root) return
      root.querySelector("[data-title]")!.textContent = title
      root.querySelector("[data-step]")!.textContent = step
      root.querySelector("[data-result]")!.textContent = result
      root.querySelectorAll("button").forEach((button) => { button.disabled = done })
    }, { title, step, result, done })
  }
  return update
}
