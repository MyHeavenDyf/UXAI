import { expect, type Page, type TestInfo } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { fixture } from "../../../opencode/test/runtime/octo-fixture"

type Fixture = Awaited<ReturnType<typeof fixture>>

// Only terminate the DSH ancestor of this exact test's blocked shell. Refuse
// ambiguous PID files, a changed executable or a different service parent.
function executor(f: Fixture, service: number, shell: number) {
  const lines = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).trim().split("\n")
  const tree = new Map(
    lines.map((line) => {
      const [pid, parent, ...args] = line.trim().split(/\s+/)
      return [Number(pid), { parent: Number(parent), command: args.join(" ") }] as const
    }),
  )
  let pid = shell
  while (pid > 1 && tree.has(pid)) {
    const proc = tree.get(pid)!
    if (
      proc.parent === service &&
      proc.command.startsWith(f.env.OPENCODE_RUNTIME_NODE_BIN + " " + f.env.OPENCODE_RUNTIME_DSH_BIN + " --profile ")
    ) {
      return pid
    }
    pid = proc.parent
  }
  throw new Error("No isolated DSH ancestor for the blocked test shell")
}

export async function recover(
  f: Fixture,
  page: Page,
  service: number,
  worker: string,
  info: TestInfo,
  restart: () => Promise<void>,
) {
  const file = (name: string) => path.join(f.workspace, name)
  const timing: { reopenMs?: number } = {}
  const { send, verify, answer, onboard, decide } = await workspace(f, page, worker)
  try {
    await send("H07-APPEND append once")
    await expect.poll(() => readFile(file("writes"), "utf8"), { timeout: 45000 }).toBe("write\n")
    const session = page.url()
    expect(session).toContain("/make/ses_")
    if (worker === "B") {
      await expect.poll(() => readFile(file("waiting"), "utf8").catch(() => "")).toMatch(/^\d+/)
      const pid = Number(await readFile(file("waiting"), "utf8"))
      const killed = executor(f, service, pid)
      process.kill(killed, "SIGKILL")
      await writeFile(file("released"), "ok")
      console.log(worker, "interrupted", killed)
      await page.reload({ waitUntil: "domcontentloaded" })
      await onboard()
      await send("H07-SAME")
      await answer("same")
      expect(f.events[1].callID).toBe(f.events[0].callID)
      expect(f.events[2].result).toContain("Interrupted operation already submitted")
      await verify(1)
      await send("H07-RETRY")
      await expect(page.getByText(/上次操作中断|interrupted operation/i)).toBeVisible({ timeout: 45000 })
      await verify(1)
      await expect(
        page
          .locator('[data-component="permission-dialog"] button')
          .filter({ hasText: /Allow always|Always allow|始终允许/ }),
      ).toHaveCount(0)
      await decide(/^(拒绝|Deny)$/i)
      await answer("retry")
      expect(f.events.some((event) => String(event.result).includes("Previous outcome unknown"))).toBe(true)
    } else {
      await expect.poll(() => f.disconnected(), { timeout: 30000 }).toBe(true)
      await answer("initial")
      await expect(page.getByText("prefix-" + f.id)).toHaveCount(1)
    }
    await verify(1)
    await send("H07-CHECK")
    await answer("check")
    expect(f.events.some((e) => e.result === "RUN-" + f.id + "\n")).toBe(true)
    await verify(1)
    await send("H07-AGAIN explicitly append a second time")
    if (worker === "B") {
      await expect(page.getByText(/上次操作中断|interrupted operation/i)).toBeVisible({ timeout: 45000 })
      await decide(/^(允许一次|Allow once)$/i)
    }
    await answer("again")
    await verify(2)
    await expect(page.locator('[data-action="prompt-submit"]:visible').first()).toHaveAttribute(
      "aria-label",
      /^(Send message|发送消息)$/i,
      { timeout: 20000 },
    )
    const started = performance.now()
    if (process.env.OCTO_H07_RELOAD === "1") {
      await page.reload({ waitUntil: "domcontentloaded" })
      await onboard()
      await answer("again")
    } else {
      const context = page.context()
      await page.close()
      if (process.env.OCTO_H07_RESTART === "1") await restart()
      const reopened = await context.newPage()
      await reopened.goto(session, { waitUntil: "domcontentloaded" })
      const ui = await workspace(f, reopened, worker, true)
      await ui.answer("again")
    }
    timing.reopenMs = Math.round(performance.now() - started)
    await verify(2)
  } catch (error) {
    console.log(
      worker,
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-800),
    )
    throw error
  } finally {
    await writeFile(
      info.outputPath(worker + ".json"),
      JSON.stringify(
        {
          worker,
          project: f.id,
          sdk: f.sdkVersion,
          ...timing,
          events: f.events,
          reopen:
            process.env.OCTO_H07_RELOAD === "1"
              ? "reload"
              : process.env.OCTO_H07_RESTART === "1"
                ? "host-restart"
                : "new-page",
          disconnected: f.disconnected(),
          writes: await readFile(file("writes"), "utf8"),
        },
        null,
        2,
      ),
    )
  }
}

async function workspace(f: Fixture, page: Page, worker: string, welcomed = false) {
  const file = (name: string) => path.join(f.workspace, name)
  const onboard = async () => {
    await page
      .getByRole("button", { name: /^(确定|Confirm)$/i })
      .first()
      .click({ timeout: 30000 })
    await expect(page.locator('[aria-describedby="dir-error"]')).toHaveCount(0)
    if (!welcomed) {
      await page.getByRole("button", { name: "立即体验" }).click({ timeout: 10000 })
      welcomed = true
    }
  }
  await onboard()
  const send = async (stage: string) => {
    const input = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
    await input.fill(stage + " " + f.id, { timeout: 20000 })
    await page.getByRole("button", { name: /^(Send message|发送消息)$/i }).click({ timeout: 30000 })
    console.log(worker, stage)
  }
  const decide = async (name: RegExp) => {
    const response = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/reply"),
      { timeout: 20000 },
    )
    await page.getByRole("button", { name }).click({ timeout: 12000 })
    expect((await response).status()).toBe(200)
  }
  const verify = async (count: number) => {
    expect(await readFile(file("result.md"), "utf8")).toBe(("RUN-" + f.id + "\n").repeat(count))
    expect(await readFile(file("writes"), "utf8")).toBe("write\n".repeat(count))
  }
  const answer = async (stage: string) => {
    await expect(page.getByText(stage + "-" + f.id, { exact: false })).toHaveCount(1, { timeout: 55000 })
  }
  return { send, verify, answer, onboard, decide }
}

export async function approve(f: Fixture, page: Page, api: string, worker: string, info: TestInfo) {
  const ui = await workspace(f, page, worker)
  const dialog = page.locator('[data-component="permission-dialog"]')
  await ui.send("H03-APPEND append once")
  const query = "?directory=" + encodeURIComponent(f.workspace)
  const requests = async () => {
    const response = await page.request.get(api + "/permission" + query)
    expect(response.ok()).toBe(true)
    return (await response.json()) as { sessionID: string; id: string }[]
  }
  await expect.poll(requests, { timeout: 60000 }).toHaveLength(1)
  const session = page.url().split("/make/")[1].split("?")[0]
  expect((await requests())[0].sessionID).toBe(session)
  await expect(dialog).toBeVisible({ timeout: 15000 })
  await page.reload({ waitUntil: "domcontentloaded" })
  await ui.onboard()
  await expect(dialog).toBeVisible({ timeout: 20000 })
  await ui.verify(0)
  await ui.decide(worker === "A" ? /^(允许一次|Allow once)$/i : /^(拒绝|Deny)$/i)
  await ui.answer("initial")
  await ui.verify(worker === "A" ? 1 : 0)
  if (worker === "B") {
    await ui.send("H03-STOP")
    await expect(dialog).toBeVisible({ timeout: 35000 })
    const pending = await requests()
    expect(pending).toHaveLength(1)
    expect((await page.request.post(api + "/session/" + session + "/abort" + query)).ok()).toBe(true)
    await expect.poll(requests, { timeout: 15000 }).toHaveLength(0)
    await expect(dialog).toBeHidden()
    expect(
      (
        await page.request.post(api + "/permission/" + pending[0].id + "/reply" + query, { data: { reply: "once" } })
      ).status(),
    ).toBe(404)
  }
  await page.reload({ waitUntil: "domcontentloaded" })
  await ui.onboard()
  await ui.answer("initial")
  await ui.verify(worker === "A" ? 1 : 0)
  await writeFile(
    info.outputPath(worker + ".json"),
    JSON.stringify(
      { worker, session, events: f.events, writes: await readFile(path.join(f.workspace, "writes"), "utf8") },
      null,
      2,
    ),
  )
}

export async function switchProject(f: Fixture, page: Page, api: string, worker: string, info: TestInfo) {
  const ui = await workspace(f, page, worker)
  const permissions = async (dir: string) => {
    const response = await page.request.get(api + "/permission?directory=" + encodeURIComponent(dir))
    expect(response.ok()).toBe(true)
    return (await response.json()) as { id: string; sessionID: string }[]
  }
  const writes = (dir: string) => readFile(path.join(dir, "writes"), "utf8")
  await ui.send("H02-FIRST")
  await ui.answer("streaming")
  const first = page.url().split("/").at(-1)!
  expect(first).toMatch(/^ses_/)
  await page
    .getByText(/^(Product \/ version not set|未设置产品\/版本)$/)
    .first()
    .click({ timeout: 10000 })
  await page.locator('[aria-describedby="dir-error"]').click({ timeout: 10000 })
  await page
    .locator(".octo-ws-item")
    .filter({ hasText: path.basename(f.other) })
    .first()
    .click({ timeout: 10000 })
  await ui.onboard()
  if (page.url().endsWith(first))
    await page
      .getByText(/^(New chat|新建对话)$/)
      .first()
      .click({ timeout: 10000 })
  await expect(page.getByText("streaming-" + f.id)).toHaveCount(0)
  f.release()
  await expect.poll(() => permissions(f.workspace), { timeout: 30000 }).toHaveLength(1)
  const [pending] = await permissions(f.workspace)
  expect(pending.sessionID).toBe(first)
  expect(await permissions(f.other)).toHaveLength(0)
  const dialog = page.locator('[data-component="permission-dialog"]')
  await expect(dialog).toHaveCount(0)
  await ui.send("H02-SECOND")
  await expect(dialog).toBeVisible({ timeout: 30000 })
  const second = page.url().split("/").at(-1)!
  expect(second).toMatch(/^ses_/)
  expect(second).not.toBe(first)
  expect((await permissions(f.other)).map((p) => p.sessionID)).toEqual([second])
  await ui.decide(/^(允许一次|Allow once)$/i)
  await ui.answer("second")
  expect(await writes(f.other)).toBe("other-" + f.id + "\n")
  expect(await writes(f.workspace)).toBe("")
  const reply = worker === "A" ? "once" : "reject"
  expect(
    (
      await page.request.post(
        api + "/permission/" + pending.id + "/reply?directory=" + encodeURIComponent(f.workspace),
        { data: { reply } },
      )
    ).status(),
  ).toBe(200)
  await expect.poll(() => f.events.filter((e) => e.action === "done").length, { timeout: 30000 }).toBe(2)
  const history = async (session: string, dir: string) => {
    const response = await page.request.get(
      api + "/session/" + session + "/message?directory=" + encodeURIComponent(dir),
    )
    expect(response.ok()).toBe(true)
    return response.text()
  }
  await expect.poll(() => history(first, f.workspace), { timeout: 20000 }).toContain("first-" + f.id)
  expect(await history(first, f.workspace)).not.toContain("second-" + f.id)
  const current = await history(second, f.other)
  expect(current).toContain("second-" + f.id)
  expect(current).not.toContain("first-" + f.id)
  const result = await Promise.all([writes(f.workspace), writes(f.other)])
  expect(result).toEqual([worker === "A" ? "before-" + f.id + "\n" : "", "other-" + f.id + "\n"])
  await expect(page.getByText("first-" + f.id)).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await ui.answer("second")
  await writeFile(
    info.outputPath(worker + ".json"),
    JSON.stringify({ worker, first, second, reply, result, events: f.events }, null, 2),
  )
}

export async function teams(f: Fixture, page: Page, api: string, worker: string, info: TestInfo) {
  f.release()
  const ui = await workspace(f, page, worker)
  await page.getByText("Test Model", { exact: true }).first().click({ timeout: 12000 })
  const toggle = page.locator("[data-new-session-team-toggle] [aria-pressed]:visible").first()
  await toggle.click({ timeout: 12000 })
  await page.locator("[data-new-session-team-confirm] button").first().click({ timeout: 12000 })
  await expect(toggle).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  const editor = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  await editor.fill("[[M13T:root]] create and delegate " + f.id, { timeout: 12000 })
  const selection = page.waitForResponse(
    (r) => r.url().includes("/team-tasks/enabled") && r.request().method() === "POST",
    { timeout: 25000 },
  )
  await editor.press("Enter")
  const response = await selection
  expect(response.status()).toBe(200)
  const session = new URL(response.url()).pathname.split("/").at(-3)!
  console.log(worker, "H04 enabled", session)
  expect(await response.json()).toMatchObject({ live: false, pending: true, enabled: true })
  await expect.poll(() => f.completed, { timeout: 35000 }).toEqual(["child-b", "child-a"])
  const board = await page.request.get(
    api + "/experimental/runtime/session/" + session + "/team-tasks?directory=" + encodeURIComponent(f.workspace),
  )
  expect(board.ok()).toBe(true)
  const data = (await board.json()) as {
    enabled: boolean
    tasks: { subject: string; ownerId: string; status: string }[]
  }
  expect(data.enabled).toBe(true)
  expect(data.tasks.map((t) => t.status)).toEqual(["completed", "completed"])
  expect(new Set(data.tasks.map((t) => t.ownerId)).size).toBe(2)
  await ui.answer("summary")
  expect(f.events[0]?.result).toEqual(["team_task_create", "team_task_create"])
  expect(f.events[1]?.result).toEqual(["subagent", "subagent"])
  expect(f.events.filter((e) => e.result === "summary")).toHaveLength(1)
  await writeFile(
    info.outputPath(worker + ".json"),
    JSON.stringify({ worker, session, events: f.events, completed: f.completed, tasks: data.tasks }, null, 2),
  )
}

export async function faults(f: Fixture, page: Page, api: string, worker: string, info: TestInfo) {
  const ui = await workspace(f, page, worker)
  const h08 = process.env.OCTO_CASE === "H08"
  const h09 = process.env.OCTO_CASE === "H09"
  const cases = h08
    ? worker === "A"
      ? ["truncated"]
      : ["missing", "wrong", "empty"]
    : h09
      ? worker === "A"
        ? ["429", "401", "cancel"]
        : ["403", "503"]
      : worker === "A"
        ? ["early", "eof"]
        : ["prefix"]
  const rows = []
  for (const action of cases) {
    await ui.send("FAULT-" + action)
    const calls = () => f.events.filter((e) => e.action === action).length
    await expect.poll(calls, { timeout: 45000 }).toBeGreaterThan(0)
    const session = api + "/session/" + page.url().split("/make/")[1].split("?")[0]
    const query = "?directory=" + encodeURIComponent(f.workspace)
    if (action === "cancel") expect((await page.request.post(session + "/abort" + query)).ok()).toBe(true)
    await expect(page.locator('[data-action="prompt-submit"]:visible').first()).toHaveAttribute(
      "aria-label",
      /^(Send message|发送消息)$/i,
      { timeout: 65000 },
    )
    const body = await page.locator("body").innerText()
    const response = await page.request.get(session + "/message" + query)
    expect(response.ok()).toBe(true)
    const messages = await response.json()
    const last = messages.at(-1)
    const error = last.info.error
    const writes = await readFile(path.join(f.workspace, "writes"), "utf8")
    console.log(worker, action, calls(), error?.name)
    if (!h08 && !h09) {
      expect(error).toBeUndefined()
      const prefix = "partial-" + action + "-" + f.id
      const answer = last.parts.map((part: { text?: string }) => part.text).join("")
      expect(answer.split(prefix).length - 1).toBe(action === "early" ? 0 : 1)
      expect(answer.split("ok-" + action + "-" + f.id)).toHaveLength(2)
    }
    rows.push({ action, attempts: calls(), error, writes })
    expect(body).not.toMatch(/登录失效|请重新登录|sign in again/i)
    expect(writes).toBe("")
    if (h08) {
      const tools = messages.flatMap((m: { parts: { type: string }[] }) => m.parts.filter((p) => p.type === "tool"))
      if (action === "empty") expect(tools).toMatchObject([{ tool: "list_agents", state: { status: "completed" } }])
      else {
        expect(tools).toHaveLength(0)
        expect(calls()).toBe(6)
        expect(error.data.message).toContain(
          action === "wrong"
            ? "wrong argument type"
            : action === "missing"
              ? "missing required argument"
              : "expected one JSON object",
        )
      }
    }
    if (h09 || (h08 && action !== "empty")) {
      expect(error).toBeTruthy()
      expect(calls()).toBeLessThanOrEqual(6)
      if (action === "cancel") {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        expect(error.name).toBe("MessageAbortedError")
        expect(calls()).toBe(1)
      } else if (h09) {
        expect(error.data.message).toContain("cause-" + action)
        expect(body).toContain("cause-" + action)
        if (action === "401" || action === "403") {
          expect(calls()).toBe(1)
          expect(error.name).toBe("ProviderAuthError")
        } else {
          expect(calls()).toBe(6)
          expect(error.data.statusCode).toBe(Number(action))
          expect(body).toMatch(action === "429" ? /频率限制|rate limit/i : /繁忙|busy|overloaded/i)
        }
      }
      continue
    }
    await ui.answer("ok-" + action)
    expect(calls()).toBe(2)
    if (!h08 && action !== "early") await expect(page.getByText("partial-" + action + "-" + f.id)).toHaveCount(1)
  }
  await writeFile(info.outputPath(worker + ".json"), JSON.stringify({ worker, rows }))
}

export async function lifecycle(
  f: Fixture,
  page: Page,
  service: number,
  worker: string,
  info: TestInfo,
  restart: () => Promise<number>,
) {
  const ui = await workspace(f, page, worker)
  const running = process.env.OCTO_H18_RUNNING === "1"
  await ui.send("H07-APPEND append once")
  const waiting = () => readFile(path.join(f.workspace, "waiting"), "utf8").catch(() => "")
  await expect.poll(waiting, { timeout: 45000 }).toMatch(/^\d+/)
  const shell = Number(await waiting())
  const dsh = executor(f, service, shell)
  // The host also has a default cwd profile. Count only the exact profile
  // which owned the blocked shell, both before and after reconnection.
  const command = execFileSync("ps", ["-o", "command=", "-p", String(dsh)], { encoding: "utf8" }).trim()
  expect(command).toContain(f.env.OPENCODE_RUNTIME_DSH_BIN + " --profile ")
  const alive = (pid: number) =>
    execFileSync("ps", ["-axo", "pid=,stat="], { encoding: "utf8" })
      .split("\n")
      .some((line) => line.trim().startsWith(pid + " ") && !line.includes("Z"))
  const count = running ? 0 : 1
  await ui.verify(count)
  const session = page.url()
  const host = worker === "A" ? service : await restart()
  if (worker === "A") process.kill(dsh, "SIGKILL")
  try {
    await expect.poll(() => [alive(dsh), alive(shell)], { timeout: 10000 }).toEqual([false, false])
  } finally {
    console.log(worker, "old DSH and shell alive", alive(dsh), alive(shell))
    await writeFile(path.join(f.workspace, "released"), "ok")
  }
  await page.reload({ waitUntil: "domcontentloaded" })
  await ui.onboard()
  expect(page.url()).toBe(session)
  await ui.send("H07-SAME")
  await ui.answer("same")
  expect(f.events[1].callID).toBe(f.events[0].callID)
  expect(f.events[2].result).toContain("Interrupted operation already submitted")
  await ui.verify(count)
  const children = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => Number(line.trim().split(/\s+/)[1]) === host && line.trim().endsWith(command))
  expect(children).toHaveLength(1)
  await writeFile(
    info.outputPath(worker + ".json"),
    JSON.stringify({
      worker,
      running,
      service,
      host,
      dsh,
      shell,
      oldAlive: [alive(dsh), alive(shell)],
      newExecutors: children.length,
      writes: count,
    }),
  )
}
