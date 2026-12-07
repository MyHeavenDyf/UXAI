import { chromium, expect, type Locator } from "@playwright/test"
import path from "node:path"
import { liveDisplay } from "./live-display"

const output = path.resolve(".artifacts/studio-canvas/live-visual")
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { slowMo: Number(process.env.STUDIO_TEST_SLOW_MS ?? 300) })
const page = browser.contexts()[0].pages().find((page) => page.url().startsWith("http://localhost:5173/"))!
page.setDefaultTimeout(7000)
const display = await liveDisplay(page)
const context = await Bun.file(".artifacts/studio-canvas/live-context.json").json() as { original: string; home: string; test?: string }
const resume = process.env.STUDIO_TEST_RESUME === "1"
const selectedGroups = (process.env.STUDIO_TEST_GROUPS ?? "").split(",").filter(Boolean)
const observations: { ids: string[]; title: string; status: string; detail: string; evidence: string; time: string }[] = []
const requests: { method: string; pathname: string }[] = []
const boardAPI: { url?: string; headers?: Record<string, string> } = {}
const errors: string[] = []
page.on("pageerror", (error) => errors.push(error.message))
page.on("request", (request) => {
  const url = new URL(request.url())
  requests.push({ method: request.method(), pathname: url.pathname })
  if (/\/studio\/sessions\/[^/]+\/board$/.test(url.pathname)) {
    boardAPI.url = request.url()
    boardAPI.headers = request.headers()
  }
})
// Enforce the user's local/UI-only scope even if a click unexpectedly submits.
await page.route(/\/studio\/generations(?:\/[^/?]+\/(?:reboot|cancel))?(?:\?|$)/, async (route) => {
  if (route.request().method() === "POST") return route.abort("blockedbyclient")
  return route.continue()
})
const resultPath = path.join(output, resume ? "retest-observations.json" : "observations.json")
await Bun.write(resultPath, "[]")
const run = async (ids: string, title: string, action: () => Promise<void>, full = false) => {
  if (selectedGroups.length && !ids.split(",").some((id) => selectedGroups.includes(id))) return
  await display(`NC-${ids.replaceAll(",", " / NC-")} · ${title}`, "执行界面操作与断言")
  const evidence = path.join(output, `${resume ? "retest-" : ""}${String(observations.length + 1).padStart(2, "0")}-${ids.replaceAll(",", "-")}.png`)
  const result = { ids: ids.split(","), title, status: full ? "passed" : "partial", detail: "本轮真实 Electron 界面操作与断言通过。", evidence, time: new Date().toISOString() }
  await action().catch((error: unknown) => {
    result.status = "failed"
    result.detail = error instanceof Error ? error.message : String(error)
  })
  await page.screenshot({ path: evidence }).catch(() => {})
  observations.push(result)
  await display(`NC-${ids.replaceAll(",", " / NC-")} · ${title}`, result.status === "failed" ? "断言未通过，保留证据待核查" : "界面操作与断言通过", `已完成 ${observations.length} 组 · ${observations.filter((item) => item.status === "failed").length} 组待核查`)
  await page.waitForTimeout(900)
  await Bun.write(resultPath, JSON.stringify({ observations, errors, testURL: context.test,
    prohibitedModelRequests: requests.filter((request) => request.method === "POST" && /\/studio\/generations/.test(request.pathname)).length }, null, 2))
  console.log(`${result.status.toUpperCase()} ${ids} ${title}${result.status === "failed" ? `: ${result.detail.slice(0, 180)}` : ""}`)
}
const board = () => page.locator(".studio-board")
const cards = () => page.locator(".studio-board-card")
const card = (name: string) => page.getByRole("article", { name, exact: true })
const select = async (name: string, shift = false) => card(name).locator(".studio-board-card-media").click({ modifiers: shift ? ["Shift"] : [] })
const key = async (value: string) => { await board().focus(); await page.keyboard.press(value) }
const save = async () => {
  await page.getByRole("button", { name: "保存画布", exact: true }).click()
  await expect(page.getByRole("button", { name: "保存画布", exact: true })).toHaveAttribute("title", "已保存", { timeout: 10000 })
}
const zoom = async (value: number | "fit") => {
  await page.getByRole("button", { name: "缩放选项", exact: true }).click()
  await page.getByRole("menuitem", { name: value === "fit" ? "显示画布所有元素" : `缩放至${value}%`, exact: true }).click()
}
const rect = async (locator: Locator) => {
  const value = await locator.boundingBox()
  if (!value) throw new Error("Element has no visible bounds")
  return value
}
const drag = async (locator: Locator, dx: number, dy: number) => {
  const box = await rect(locator)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 })
  await page.mouse.up()
}
const project = async () => {
  await expect(page.locator(".studio-board")).toBeVisible()
  await page.waitForTimeout(500)
  if (!await page.getByText("选择项目&版本", { exact: true }).isVisible()) return
  await page.getByRole("button", { name: "确定", exact: true }).click()
  await expect(page.getByText("选择项目&版本", { exact: true })).toBeHidden()
}
const create = async (name: string, x: number, y: number, kind = "图片") => {
  const graph = page.locator(".studio-board-graph")
  const bounds = await rect(graph)
  await graph.dblclick({ position: { x: x - bounds.x, y: y - bounds.y } })
  await page.locator(".studio-board-create-menu").getByRole("menuitem", { name: `${kind}生成`, exact: true }).click()
  const selected = page.locator(".studio-board-card.selected")
  await selected.locator(".studio-board-card-title").dblclick()
  await page.getByRole("textbox", { name: "节点名称", exact: true }).fill(name)
  await page.getByRole("textbox", { name: "节点名称", exact: true }).press("Enter")
  await expect(card(name)).toBeVisible()
}

if (await page.getByText("选择项目&版本", { exact: true }).isVisible()) {
  await page.getByRole("button", { name: "确定", exact: true }).click()
  await expect(page.getByText("选择项目&版本", { exact: true })).toBeHidden()
}
if (resume) {
  expect(page.url()).toBe(context.test)
  await expect(page.locator(".studio-board-name")).toContainText("[QA]")
}
if (!resume && await board().isVisible()) await page.getByRole("button", { name: "退出画布", exact: true }).click()
await run("001", "Studio 页签切换不创建会话或任务", async () => {
  await page.getByRole("tab", { name: "对话", exact: true }).click()
  await expect(page.getByRole("tab", { name: "对话", exact: true })).toHaveAttribute("aria-selected", "true")
  const before = requests.filter((request) => request.method === "POST" && /\/(session|studio\/generations)$/.test(request.pathname)).length
  await page.getByRole("tab", { name: "画布", exact: true }).click()
  await expect(page.getByRole("tab", { name: "画布", exact: true })).toHaveAttribute("aria-selected", "true")
  expect(requests.filter((request) => request.method === "POST" && /\/(session|studio\/generations)$/.test(request.pathname))).toHaveLength(before)
})
await run("004", "首页空提示词不可发送", async () => {
  await expect(page.getByRole("button", { name: "生成", exact: true })).toBeDisabled()
}, true)
await run("005", "首页真实最近画布与更多入口", async () => {
  await expect(page.locator(".studio-board-recent")).toBeVisible()
  await expect(page.locator(".studio-board-recent-more")).toBeVisible()
  await expect(page.locator(".studio-board-recent-card")).not.toHaveCount(0)
})
await run("002,008", "新建空画布及退出回到画布页签", async () => {
  await page.getByRole("button", { name: /新建画布/ }).click()
  await expect(board()).toBeVisible()
  await expect(cards()).toHaveCount(0)
  await expect(page.getByText(/双击画布开启创作/)).toBeVisible()
  await page.getByRole("button", { name: "退出画布", exact: true }).click()
  await expect(page.getByRole("tab", { name: "画布", exact: true })).toHaveAttribute("aria-selected", "true")
}, true)
// Start one isolated board; all subsequent mutations belong to this board.
if (!resume) await page.getByRole("button", { name: /新建画布/ }).click()
await expect(board()).toBeVisible()
await run("021,022,024,101", "双击创建与节点改名、首次自动保存", async () => {
  const bounds = await rect(board())
  await create("QA-A", bounds.x + bounds.width * 0.22, bounds.y + bounds.height * 0.3)
  await create("QA-B", bounds.x + bounds.width * 0.47, bounds.y + bounds.height * 0.3)
  await create("QA-C", bounds.x + bounds.width * 0.72, bounds.y + bounds.height * 0.3)
  await save()
  await expect(cards()).toHaveCount(3)
  context.test = page.url()
  expect(context.test).toMatch(/\/studio\/ses_/)
  await Bun.write(".artifacts/studio-canvas/live-context.json", JSON.stringify(context, null, 2))
})
await run("009", "画布改名、取消与空名称", async () => {
  await page.locator(".studio-board-name").dblclick()
  await page.getByRole("textbox", { name: "画布名称", exact: true }).fill("[QA] 无限画布可视化测试")
  await page.getByRole("textbox", { name: "画布名称", exact: true }).press("Enter")
  await expect(page.locator(".studio-board-name")).toHaveText("[QA] 无限画布可视化测试")
  await page.locator(".studio-board-name").dblclick()
  await page.getByRole("textbox", { name: "画布名称", exact: true }).fill("取消名称")
  await page.getByRole("textbox", { name: "画布名称", exact: true }).press("Escape")
  await expect(page.locator(".studio-board-name")).toHaveText("[QA] 无限画布可视化测试")
  await page.locator(".studio-board-name").dblclick()
  await page.getByRole("textbox", { name: "画布名称", exact: true }).fill(" ")
  await page.getByRole("textbox", { name: "画布名称", exact: true }).press("Enter")
  await expect(page.locator(".studio-board-name")).toHaveText("[QA] 无限画布可视化测试")
})
await run("013,015", "缩放按钮倍率、预设与适应全部", async () => {
  await zoom(100)
  await page.getByRole("button", { name: "放大画布", exact: true }).click()
  await expect(page.getByRole("button", { name: "缩放选项", exact: true })).toHaveText("125%")
  await page.getByRole("button", { name: "缩小画布", exact: true }).click()
  await expect(page.getByRole("button", { name: "缩放选项", exact: true })).toHaveText("100%")
  for (const value of [50, 100, 200]) {
    await zoom(value)
    await expect(page.getByRole("button", { name: "缩放选项", exact: true })).toHaveText(`${value}%`)
  }
  await zoom("fit")
  expect(parseInt(await page.getByRole("button", { name: "缩放选项", exact: true }).innerText())).toBeLessThanOrEqual(100)
  await zoom(100)
}, true)
await run("011,012,016", "真实鼠标滚轮平移、修饰键缩放与空格释放", async () => {
  const before = await rect(card("QA-A"))
  const bounds = await rect(board())
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.8)
  await page.mouse.wheel(40, 60)
  await expect.poll(async () => (await rect(card("QA-A"))).y).not.toBe(before.y)
  await expect(page.getByRole("button", { name: "缩放选项", exact: true })).toHaveText("100%")
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -10)
  await page.keyboard.up("Control")
  await expect.poll(async () => await page.getByRole("button", { name: "缩放选项", exact: true }).innerText()).not.toBe("100%")
  await zoom(100)
  await board().focus()
  await page.keyboard.down("Space")
  await expect(board()).toHaveAttribute("data-tool", "pan")
  await page.keyboard.up("Space")
  await expect(board()).toHaveAttribute("data-tool", "select")
})
await run("025,026", "节点拖动门槛及无吸附", async () => {
  await zoom(100)
  const media = card("QA-A").locator(".studio-board-card-media")
  const before = await rect(media)
  await drag(media, 2, 1)
  const small = await rect(media)
  expect(Math.abs(small.x - before.x)).toBeLessThan(1)
  await drag(media, 17, 13)
  await expect.poll(async () => Math.round((await rect(media)).x - before.x)).toBe(17)
  expect(Math.abs((await rect(media)).y - before.y - 13)).toBeLessThanOrEqual(1.1)
})
await run("027,029,030,082", "独立草稿、设置与输入快捷键保护", async () => {
  await select("QA-A")
  await page.locator(".studio-board-composer textarea").fill("QA-A 独立草稿")
  await page.locator('button[title="图片设置"]').click()
  await page.getByRole("button", { name: "16:9", exact: true }).click()
  await page.keyboard.press("Escape")
  await select("QA-B")
  await expect(page.locator(".studio-board-composer textarea")).toHaveValue("")
  await page.locator(".studio-board-composer textarea").fill("QA-B 独立草稿")
  await select("QA-A")
  await expect(page.locator(".studio-board-composer textarea")).toHaveValue("QA-A 独立草稿")
  const count = await cards().count()
  await page.locator(".studio-board-composer textarea").press("Backspace")
  await expect(cards()).toHaveCount(count)
  await page.locator(".studio-board-composer textarea").fill("QA-A 独立草稿")
})
await run("017,051,052,053", "Shift 多选、整体拖动与编组", async () => {
  await select("QA-A")
  await select("QA-B", true)
  await expect(page.locator(".studio-board-card.selected")).toHaveCount(2)
  await expect(page.locator(".studio-board-composer")).toHaveCount(0)
  const a = await rect(card("QA-A"))
  const b = await rect(card("QA-B"))
  await drag(card("QA-A").locator(".studio-board-card-media"), 19, 11)
  const nextA = await rect(card("QA-A"))
  const nextB = await rect(card("QA-B"))
  expect(Math.round(nextA.x - a.x)).toBe(19)
  expect(Math.round(nextB.x - b.x)).toBe(19)
  await page.getByRole("button", { name: "创建编组", exact: true }).click()
  await expect(page.locator('[data-cell-id^="group:"]')).toHaveCount(1)
  await expect(page.getByRole("button", { name: "解除编组", exact: true })).toBeVisible()
})
await run("054,055,056", "编组改名、整体拖动与成员独立移动", async () => {
  const group = page.locator('[data-cell-id^="group:"]')
  await group.locator("text").dblclick()
  await page.getByRole("textbox", { name: "编组名称", exact: true }).fill("QA 编组")
  await page.getByRole("textbox", { name: "编组名称", exact: true }).press("Enter")
  await expect(group).toContainText("QA 编组")
  const a = await rect(card("QA-A"))
  const b = await rect(card("QA-B"))
  const box = await rect(group.locator("rect"))
  await page.mouse.move(box.x + 5, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + 28, box.y + 22, { steps: 8 })
  await page.mouse.up()
  expect(Math.round((await rect(card("QA-A"))).x - a.x)).toBe(23)
  expect(Math.round((await rect(card("QA-B"))).x - b.x)).toBe(23)
  const bBefore = await rect(card("QA-B"))
  await drag(card("QA-A").locator(".studio-board-card-media"), 15, 9)
  expect(Math.round((await rect(card("QA-B"))).x - bBefore.x)).toBe(0)
})
await run("057,058,059", "解组与水平/垂直整理间距", async () => {
  await page.keyboard.press("Escape")
  await zoom("fit")
  if (!await page.locator('[data-cell-id^="group:"]').count()) {
    await select("QA-A")
    await select("QA-B", true)
    await page.getByRole("button", { name: "创建编组", exact: true }).click()
  }
  // Clicking the group selects the whole group again after member-only dragging.
  const group = page.locator('[data-cell-id^="group:"]')
  const bounds = await rect(group.locator("rect"))
  await page.mouse.click(bounds.x + 4, bounds.y + 4)
  await page.getByRole("button", { name: "解除编组", exact: true }).click()
  await expect(group).toHaveCount(0)
  await select("QA-A")
  await select("QA-B", true)
  await page.getByRole("button", { name: /^整理/ }).click()
  await page.getByRole("menuitem", { name: "水平排列", exact: true }).click()
  await zoom(100)
  const a = await rect(card("QA-A").locator(".studio-board-card-media"))
  const b = await rect(card("QA-B").locator(".studio-board-card-media"))
  expect(Math.round(Math.abs(b.x - a.x) - (a.x < b.x ? a.width : b.width))).toBe(40)
  await page.getByRole("button", { name: /^整理/ }).click()
  await page.getByRole("menuitem", { name: "垂直排列", exact: true }).click()
  await zoom(100)
  const av = await rect(card("QA-A").locator(".studio-board-card-media"))
  const bv = await rect(card("QA-B").locator(".studio-board-card-media"))
  expect(Math.round(Math.abs(bv.y - av.y) - (av.y < bv.y ? av.height : bv.height))).toBe(36)
})
await run("020,061,062,063,064,065,066", "小地图、右键复制粘贴与撤销", async () => {
  await page.getByRole("button", { name: "小地图", exact: true }).click()
  await expect(page.locator(".studio-board-minimap svg rect")).toHaveCount(4)
  await select("QA-A")
  await card("QA-A").locator(".studio-board-card-media").click({ button: "right" })
  const menu = page.getByRole("menu", { name: "画布操作", exact: true })
  await expect(menu.getByRole("menuitem", { name: /^设置为封面/ })).toBeDisabled()
  await menu.getByRole("menuitem", { name: /^复制/ }).click()
  await key("Control+v")
  await expect(cards()).toHaveCount(4)
  await key("Control+z")
  await expect(cards()).toHaveCount(3)
  await page.getByRole("button", { name: "小地图", exact: true }).click()
})
await run("068,070,102", "节点删除与撤销恢复，然后刷新保持草稿", async () => {
  await select("QA-C")
  await key("Delete")
  await expect(cards()).toHaveCount(2)
  await save()
  await key("Control+z")
  await expect(cards()).toHaveCount(3)
  await save()
  context.test = page.url()
  await page.reload()
  await project()
  await expect(cards()).toHaveCount(3)
  await select("QA-A")
  await expect(page.locator(".studio-board-composer textarea")).toHaveValue("QA-A 独立草稿")
  await Bun.write(".artifacts/studio-canvas/live-context.json", JSON.stringify(context, null, 2))
})
await run("067", "刷新后撤销栈不保留", async () => {
  await key("Control+z")
  await expect(cards()).toHaveCount(3)
})
await run("071,072,075", "真实 PNG/JPG/WebP 及透明图上传", async () => {
  const before = await cards().count()
  await page.locator('input[aria-label="上传画布图片"]').setInputFiles([
    "/private/tmp/studio-canvas-fixtures/测试素材-横图.png",
    "/private/tmp/studio-canvas-fixtures/测试素材-横图.jpg",
    "/private/tmp/studio-canvas-fixtures/测试素材-横图.webp",
    "/private/tmp/studio-canvas-fixtures/portrait.png",
  ])
  await expect(cards()).toHaveCount(before + 4, { timeout: 15000 })
  await save()
  await zoom("fit")
  const uploaded = card("测试素材-横图.png")
  await expect(uploaded.locator("img")).toBeVisible()
  expect(await uploaded.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640)
})
await run("073", "空文件与损坏图片不能产生空壳节点", async () => {
  const before = await cards().count()
  await page.locator('input[aria-label="上传画布图片"]').setInputFiles("/private/tmp/studio-canvas-fixtures/empty.png")
  await expect(page.locator(".studio-board-notice")).toContainText("10MB")
  await expect(cards()).toHaveCount(before)
  await page.locator('input[aria-label="上传画布图片"]').setInputFiles("/private/tmp/studio-canvas-fixtures/broken.png")
  await expect(page.locator(".studio-board-notice")).toContainText(/失败|有效|解码|格式|损坏/)
  await expect(cards()).toHaveCount(before)
})
await run("076,117", "真实资产库查看、取消及键盘退出", async () => {
  const before = await cards().count()
  await page.getByRole("button", { name: "素材库", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "资产库", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog", { name: "资产库", exact: true })).toHaveCount(0)
  await expect(cards()).toHaveCount(before)
})
await run("078,112", "上传原图比例与手动封面", async () => {
  await zoom(100)
  await zoom("fit")
  await select("测试素材-横图.png")
  await card("测试素材-横图.png").locator(".studio-board-card-media").click({ button: "right" })
  await page.getByRole("menuitem", { name: /^设置为封面/ }).click()
  await expect(page.locator(".studio-board-cover-badge")).toHaveCount(1)
  await save()
  await page.reload()
  await project()
  await expect(page.locator(".studio-board-cover-badge")).toHaveCount(1)
})
await run("111,113", "真实桌面视觉与浮层边界截图", async () => {
  await zoom("fit")
  await select("QA-A")
  await expect(page.locator(".studio-board-composer")).toBeVisible()
  const box = await rect(page.locator(".studio-board-composer"))
  const bounds = await rect(board())
  expect(box.x).toBeGreaterThanOrEqual(bounds.x)
  expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
  await page.locator('button[title="图片设置"]').click()
  await expect(page.locator(".studio-image-settings-menu")).toBeVisible()
})
await run("117", "系统主题切换保持浅色画布", async () => {
  const before = await board().evaluate((element) => getComputedStyle(element).backgroundColor)
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" })
  expect(await board().evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(before)
  await page.emulateMedia({ colorScheme: null, reducedMotion: null })
})
await page.keyboard.press("Escape")
await save().catch(() => {})
await Bun.write(path.join(output, "network-summary.json"), JSON.stringify({ requests, modelScope: "用户选择仅界面和本地测试，真实模型未调用" }, null, 2))
await display("界面测试结束", "逐项结果与截图已保存", `${observations.length} 组完成 · ${observations.filter((item) => item.status === "failed").length} 组待核查`, true)
console.log(JSON.stringify({ output, groups: observations.length, failed: observations.filter((item) => item.status === "failed").map((item) => item.ids), testURL: context.test }, null, 2))
process.exit(0)
