import { expect, test } from "@playwright/test"

function target(kind: "home" | "board") {
  const name = kind === "home" ? "STUDIO_HOME_URL" : "STUDIO_CANVAS_URL"
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name} to the running test app's ${kind} URL. No server will be started.`)
  return value
}

test("NC-001 real Studio tabs switch without creating sessions or generations", async ({ page }) => {
  const creations: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(?:session|studio\/generations)(?:\?|$)/.test(new URL(request.url()).pathname))
      creations.push(request.url())
  })
  await page.goto(target("home"))
  await expect(page.getByRole("tab", { name: "对话", exact: true })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("tab", { name: "画布", exact: true }).click()
  await expect(page.getByRole("tab", { name: "画布", exact: true })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("tab", { name: "对话", exact: true }).click()
  expect(creations).toEqual([])
})

test("NC-002 empty canvas opens from the real homepage", async ({ page }) => {
  await page.goto(target("home"))
  await page.getByRole("tab", { name: "画布", exact: true }).click()
  await page.getByRole("button", { name: "新建画布", exact: true }).click()
  await expect(page.locator(".studio-board")).toBeVisible()
  await expect(page.locator(".studio-board-card")).toHaveCount(0)
  await expect(page.getByText("双击画布开启创作", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "退出画布", exact: true }).click()
  await expect(page.getByRole("tab", { name: "画布", exact: true })).toHaveAttribute("aria-selected", "true")
})

test("NC-111 NC-113 capture real layout at supported viewport sizes", async ({ page }, info) => {
  await page.goto(target("board"))
  await expect(page.locator(".studio-board")).toBeVisible()
  for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport)
    await expect(page.locator(".studio-board-tools")).toBeVisible()
    const card = page.locator(".studio-board-card").first()
    await expect(card).toBeVisible()
    await card.click()
    await page.screenshot({ path: info.outputPath(`canvas-${viewport.width}.png`), fullPage: true })
  }
  info.annotations.push({ type: "manual-review", description: "Compare captured layouts with the prototype and approved D6 rules; screenshots are not a visual PASS." })
})

test("NC-117 fixed light canvas retains its background when system theme changes", async ({ page }) => {
  await page.goto(target("board"))
  await expect(page.locator(".studio-board")).toBeVisible()
  const background = () => page.locator(".studio-board").evaluate((element) => getComputedStyle(element).backgroundColor)
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" })
  const light = await background()
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" })
  expect(await background()).toBe(light)
  expect(light).not.toBe("rgb(0, 0, 0)")
})

test("NC-118 measure pan and zoom on a prepared 100 300 or 500 node canvas", async ({ page }, info) => {
  const count = Number(process.env.STUDIO_CANVAS_NODE_COUNT)
  if (![100, 300, 500].includes(count)) throw new Error("Prepare a test board and set STUDIO_CANVAS_NODE_COUNT=100, 300 or 500")
  await page.goto(target("board"))
  await expect(page.locator(".studio-board-card")).toHaveCount(count)
  const viewport = page.locator(".studio-board-graph")
  const bounds = await viewport.boundingBox()
  if (!bounds) throw new Error("Canvas has no visible bounds")
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  const sampling = { done: false, iteration: 0 }
  const sample = page.evaluate(async () => {
    const frames: number[] = []
    const longTasks: number[] = []
    const observer = PerformanceObserver.supportedEntryTypes.includes("longtask")
      ? new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => entry.duration))) : undefined
    observer?.observe({ type: "longtask", buffered: false })
    await new Promise<void>((resolve) => {
      const tick = (now: number) => {
        frames.push(now)
        if (frames.length < 180) return void requestAnimationFrame(tick)
        resolve()
      }
      requestAnimationFrame(tick)
    })
    observer?.disconnect()
    const intervals = frames.slice(1).map((time, index) => time - frames[index]).sort((a, b) => a - b)
    return { samples: intervals.length, median: intervals[Math.floor(intervals.length / 2)],
      p95: intervals[Math.floor(intervals.length * 0.95)], max: intervals.at(-1), longTasks,
      nodes: document.querySelectorAll(".studio-board-card").length,
      edges: document.querySelectorAll(".x6-edge").length,
      videos: document.querySelectorAll("video").length }
  })
  const interaction = async () => {
    while (!sampling.done) {
      await page.mouse.wheel(sampling.iteration % 2 ? -12 : 12, 8)
      await page.keyboard.down("Control")
      await page.mouse.wheel(0, sampling.iteration % 2 ? 4 : -4)
      await page.keyboard.up("Control")
      sampling.iteration++
    }
  }
  const [frames] = await Promise.all([sample.finally(() => { sampling.done = true }), interaction()])
  const metrics = { ...frames, interactionCycles: sampling.iteration, nodeCount: count,
    browser: page.context().browser()?.version(), userAgent: await page.evaluate(() => navigator.userAgent) }
  expect(metrics.samples).toBe(179)
  expect(metrics.nodes).toBe(count)
  await info.attach("frame-metrics", { body: JSON.stringify(metrics, null, 2), contentType: "application/json" })
  info.annotations.push({ type: "manual-review", description: "Observational metrics only. Acceptance thresholds and representative media/edge load require approval." })
})

test("NC-119 repeated real canvas mounts preserve node count without page errors", async ({ page }, info) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  const samples: { iteration: number; nodes: number; heap?: number }[] = []
  for (const iteration of Array.from({ length: 10 }, (_, index) => index)) {
    await page.goto(target("board"))
    await expect(page.locator(".studio-board")).toBeVisible()
    samples.push(await page.evaluate((iteration) => {
      const memory = performance as Performance & { memory?: { usedJSHeapSize: number } }
      return { iteration, nodes: document.querySelectorAll(".studio-board-card").length, heap: memory.memory?.usedJSHeapSize }
    }, iteration))
    await page.getByRole("button", { name: "退出画布", exact: true }).click()
    await expect(page.locator(".studio-board")).toHaveCount(0)
  }
  expect(errors).toEqual([])
  expect(new Set(samples.map((sample) => sample.nodes)).size).toBe(1)
  await info.attach("mount-memory-samples", { body: JSON.stringify(samples, null, 2), contentType: "application/json" })
  info.annotations.push({ type: "manual-review", description: "Check heap snapshots, retained listeners and media resources. Equal node counts do not prove absence of memory leaks." })
})
