import { _electron, expect, type ElectronApplication } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { realpath } from "node:fs/promises"
import path from "node:path"

export type Client = {
  page: import("@playwright/test").Page
  request: (route: string, body?: unknown) => Promise<Response>
  server: { url: string; username: string; password: string }
}

export function launchPackaged(input: { exe: string; cwd: string; profile?: string; env: Record<string, string> }) {
  // Same guard as in run.ts, for callers that build their own environment: an
  // inherited ELECTRON_RUN_AS_NODE turns the installed app into a Node process
  // that exits before any window opens.
  const env = { ...input.env }
  delete env.ELECTRON_RUN_AS_NODE
  return _electron.launch({
    executablePath: input.exe,
    cwd: input.cwd,
    args: input.profile ? ["--user-data-dir=" + input.profile] : [],
    env,
  })
}

/** Formal packaged evidence must come from the installed copy, never the development bundle. */
export function assertInstalledApp(exe: string) {
  const resolved = path.resolve(exe)
  expect(resolved, "H18/M3 正式证据必须使用安装副本，不能使用开发包").not.toContain(`${path.sep}m2-local${path.sep}`)
  expect(resolved).not.toContain(`${path.sep}desktop${path.sep}dist${path.sep}`)
  return resolved
}

/** A fresh profile opens a loading overlay first and closes it once the main window is ready. */
export async function mainWindow(app: ElectronApplication) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    const main = app.windows().find((candidate) => candidate.url().endsWith("/index.html"))
    if (main) return main
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error("main window did not appear")
}

export async function connectPackaged(
  app: ElectronApplication,
  input: { profile: string; resources: string; directory: string },
): Promise<Client> {
  const userData = await realpath(await app.evaluate(({ app }) => app.getPath("userData")))
  if (input.profile) expect(userData).toBe(await realpath(input.profile))
  expect(await app.evaluate(({ app }) => app.isPackaged && process.resourcesPath)).toBe(input.resources)
  const page = await mainWindow(app)
  await page.waitForURL(/^oc:\/\/renderer/, { waitUntil: "domcontentloaded" })
  const server = await page.evaluate(() =>
    (
      window as unknown as {
        api: { awaitInitialization: (cb: () => void) => Promise<{ url: string; username: string; password: string }> }
      }
    ).api.awaitInitialization(() => {}),
  )
  expect(new URL(server.url).hostname).toBe("127.0.0.1")
  const query = "?directory=" + encodeURIComponent(input.directory)
  // The local API is authenticated: the same request without credentials must be rejected.
  expect((await fetch(new URL("/session" + query, server.url), { signal: AbortSignal.timeout(10000) })).status).toBe(401)
  const request = async (route: string, body?: unknown) => {
    const response = await fetch(new URL(route + query, server.url), {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + Buffer.from(server.username + ":" + server.password).toString("base64"),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45000),
    })
    console.log(route, response.status)
    expect(response.ok).toBe(true)
    return response
  }
  return { page, request, server }
}

/** Live (non-zombie) processes as pid -> ppid. */
export const live = () =>
  new Map(
    execFileSync("ps", ["-axo", "pid=,ppid=,stat="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .flatMap((line) => {
        const [pid, ppid, stat] = line.trim().split(/\s+/)
        return stat!.includes("Z") ? [] : [[Number(pid), Number(ppid)] as const]
      }),
  )

/** All processes as pid -> { ppid, command }. */
export const snapshot = () =>
  new Map(
    execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => {
        const [pid, ppid, ...args] = line.trim().split(/\s+/)
        return [Number(pid), { ppid: Number(ppid), command: args.join(" ") }] as const
      }),
  )

/**
 * Confirm the project dialog and wait until the composer is usable. The dialog can appear a
 * moment after the window is ready; while it is open the project is not active and the
 * session does not receive live updates.
 */
export async function settleApp(client: Client) {
  const page = client.page
  // The project dialog only needs a click when it is open; a disabled confirm is left alone.
  for (const name of [/^(确定|Confirm)$/i, /^立即体验$/]) {
    const button = page.getByRole("button", { name }).first()
    if (await button.isVisible().catch(() => false)) await button.click({ timeout: 10000 }).catch(() => {})
  }
  await page.locator('.ProseMirror[contenteditable="true"]:visible').first().waitFor({ timeout: 45000 })
}

/** Complete the first-run project/welcome flow through the UI. Only the native folder picker is stubbed. */
export async function completeOnboarding(client: Client, app: ElectronApplication, directory: string) {
  const page = client.page
  // The task book allows manual handling for native dialogs; the picker is stubbed to the
  // throw-away workspace so the rest of the flow still goes through the product UI.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, directory)
  const confirm = page.getByRole("button", { name: /^(确定|Confirm)$/i }).first()
  if (await confirm.isVisible().catch(() => false)) {
    const switcher = page.locator('button[aria-required="true"]').first()
    if (await switcher.isVisible().catch(() => false)) {
      const current = await switcher.innerText().catch(() => "")
      if (!current.includes(path.basename(directory))) {
        await switcher.click({ timeout: 10000 })
        const choose = page.locator(".octo-ws-menu .octo-ws-choose").first()
        await expect(choose).toBeVisible({ timeout: 10000 })
        await choose.click({ timeout: 10000 })
        await expect(switcher).toContainText(path.basename(directory), { timeout: 15000 })
      }
    }
    await confirm.click({ timeout: 10000 })
  }
  const start = page.getByRole("button", { name: /^立即体验$/ }).first()
  if (await start.isVisible().catch(() => false)) await start.click({ timeout: 10000 })
  await page.locator('.ProseMirror[contenteditable="true"]:visible').first().waitFor({ timeout: 45000 })
}

/** Send a prompt from the composer, so the application creates and owns the session. */
export async function sendPrompt(client: Client, text: string) {
  const page = client.page
  const input = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  const submit = page.locator('[data-action="prompt-submit"]:visible').first()
  for (let attempt = 0; attempt < 6; attempt++) {
    // A dialog that is still open intercepts the click; dismiss it and start over.
    const dialog = page.getByRole("button", { name: /^(确定|Confirm|立即体验)$/i }).first()
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(1500)
    }
    // The button only sends while the session is idle; during a turn the same button stops it.
    await expect(submit).toHaveAttribute("aria-label", /^(Send message|发送消息)$/i, { timeout: 65000 })
    await input.fill(text, { timeout: 20000 })
    await expect(submit).toBeEnabled({ timeout: 15000 })
    try {
      await submit.click({ timeout: 8000 })
      return
    } catch (error) {
      if (attempt === 5) throw error
      await page.waitForTimeout(1000)
    }
  }
}

/**
 * Open the session page. The packaged renderer routes by hash. `ready` is a text that proves
 * the session is rendered; it is awaited, never reloaded, because a reload drops the window
 * state that made an API-created session visible in the first place.
 */
export async function openSession(client: Client, sessionId: string, ready?: string) {
  const page = client.page
  const editor = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  await settleApp(client)
  await page.goto(page.url().split("#")[0]! + "#/make/" + sessionId, { waitUntil: "domcontentloaded" })
  await editor.waitFor({ timeout: 45000 })
  if (!ready) return
  await expect(page.getByText(ready, { exact: false }).first()).toBeVisible({ timeout: 30000 })
  await expect(page).toHaveURL(new RegExp("#/make/" + sessionId + "$"), { timeout: 15000 })
}

/** Open a session through the project/session sidebar, not by direct route. */
export async function openSessionFromSidebar(client: Client, sessionId: string, ready?: string) {
  const page = client.page
  await settleApp(client)
  const row = page.locator(`[data-session-id="${sessionId}"]`).first()
  if (!(await row.isVisible().catch(() => false))) {
    const toggle = page.getByRole("button", { name: /sidebar|侧边栏/i }).first()
    if (await toggle.isVisible().catch(() => false)) await toggle.click({ timeout: 5000 }).catch(() => {})
  }
  await expect(row).toBeVisible({ timeout: 30000 })
  const link = row.locator("a").first()
  if (await link.count()) await link.click({ timeout: 10000 })
  else await row.click({ timeout: 10000 })
  await expect(page).toHaveURL(new RegExp("#/make/" + sessionId + "$"), { timeout: 15000 })
  if (!ready) return
  await expect(page.getByText(ready, { exact: false }).first()).toBeVisible({ timeout: 30000 })
}

/** Start a new session through the project sidebar, not by direct route. */
export async function newSessionFromSidebar(client: Client) {
  const page = client.page
  await settleApp(client)
  const button = page
    .locator('[data-action="workspace-new-session"], [data-sidebar-shell] button')
    .filter({ hasText: /新建对话|New chat/ })
    .first()
  if (!(await button.isVisible().catch(() => false))) {
    const toggle = page.getByRole("button", { name: /sidebar|侧边栏/i }).first()
    if (await toggle.isVisible().catch(() => false)) await toggle.click({ timeout: 5000 }).catch(() => {})
  }
  await expect(button).toBeVisible({ timeout: 30000 })
  await button.click({ force: true, timeout: 10000 })
  await page.locator('.ProseMirror[contenteditable="true"]:visible').first().waitFor({ timeout: 45000 })
}

export async function decide(client: Client, name: RegExp) {
  const response = client.page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/reply"),
    { timeout: 20000 },
  )
  await client.page.getByRole("button", { name }).click({ timeout: 12000 })
  expect((await response).status()).toBe(200)
}

/** Close an Electron app even when a modal window refuses to quit. */
export async function closeApp(app: ElectronApplication) {
  const child = (() => {
    try {
      return app.process()
    } catch {
      // The handle is gone once the process was killed from the outside.
      return null
    }
  })()
  if (!child || child.signalCode || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once("exit", resolve))
  await Promise.race([app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 20000))])
  if (!child.signalCode && child.exitCode === null) child.kill("SIGKILL")
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))])
}
