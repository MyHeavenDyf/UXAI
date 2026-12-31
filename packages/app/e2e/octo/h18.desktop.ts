import { expect, test } from "@playwright/test"
import { fixture } from "../../../opencode/test/runtime/octo-fixture"
import { readFile, readdir, realpath, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { once } from "node:events"
import { createHash } from "node:crypto"
import { record } from "./report"
import { closeApp, connectPackaged, decide, launchPackaged, live, openSession, settleApp, snapshot, type Client } from "./packaged"

const target = process.env.OCTO_H18_TARGET ?? "desktop"
const running = process.env.OCTO_H18_RUNNING === "1"
const faultWindow = running ? "running" : "before-ack"
const executor = `packaged:H18:${target}:${faultWindow}`
process.env.OCTO_CASE = "H18"
// The trace is evidence for every fault, not only for failures. The runner writes it
// into the test output directory when the test ends, so the summary checks it there.
test.use({ trace: "on" })

type Message = {
  info: { id: string; role: string; error?: { name: string; data: { message: string } } }
  parts: { type: string; text?: string; tool?: string; callID?: string; state?: { status?: string; output?: string } }[]
}

test(`H18 ${target} ${faultWindow}`, async ({}, info) => {
  test.setTimeout(900_000)
  // Launch only the test-profile capable local development package.
  const exe = await realpath("../desktop/dist/m2-local/mac/Octo Agent Dev.app/Contents/MacOS/Octo Agent Dev")
  const archive = await readFile(path.resolve(exe, "../../Resources/app.asar"))
  expect(archive.includes("OCTO_TEST_USER_DATA") && archive.includes("OCTO_TEST_SKIP_MIGRATION")).toBe(true)
  const resources = path.resolve(exe, "../../Resources")
  expect(["dsh", "service", "desktop"]).toContain(target)
  process.env.OCTO_NODE_BIN = path.join(resources, "node/bin/node")
  process.env.OCTO_DSH_BIN = path.join(resources, "dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
  process.env.OPENCODE_PLUGIN_SDK_DIR = path.join(resources, "plugin-sdk")
  const f = await fixture("crash")
  const profile = path.join(f.root, "profile")
  const start = () =>
    launchPackaged({
      exe,
      // The desktop fault restarts the whole application: with the workspace as the application
      // directory the restarted app finds the session in its own default project.
      cwd: target === "desktop" ? f.workspace : f.root,
      profile,
      env: {
        ...f.env,
        PATH: f.env.PATH ?? "/usr/bin:/bin",
        TMPDIR: f.root,
        OCTO_TEST_USER_DATA: profile,
        OCTO_TEST_SKIP_MIGRATION: "1",
        OPENCODE_RUNTIME_PLUGIN_ROOT: path.resolve(exe, "../../Resources/runtime-plugins"),
        OPENCODE_CONFIG: path.join(f.env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
      },
    })
  const connect = (app: Awaited<ReturnType<typeof start>>) =>
    connectPackaged(app, { profile, resources, directory: f.workspace })
  const file = (name: string) => path.join(f.workspace, name)
  const writes = () => readFile(file("writes"), "utf8")
  const expectedWrites = (count: number) => "write\n".repeat(count)
  const prompt = (stage: string) => ({
    agent: "octo_design",
    model: { providerID: "octo-test", modelID: "test-model" },
    parts: [{ type: "text", text: stage + " " + f.id }],
  })
  const app = await start()
  const startedAt = Date.now()
  const evidence: Record<string, unknown> = { target, window: faultWindow, executor, head: process.env.OCTO_HEAD ?? "" }
  let failure: Error | null = null
  let reopened: Awaited<ReturnType<typeof start>> | undefined
  let active: Client | undefined
  try {
    const first = await connect(app)
    active = first
    f.release()
    const session = (await (await first.request("/session", { agent: "octo_design" })).json()) as { id: string }
    await first.request("/session/" + session.id + "/prompt_async", prompt("H07-APPEND"))
    const url = "/session/" + session.id + "/prompt_async"
    const messages = async (client = first) =>
      (await (await client.request("/session/" + session.id + "/message")).json()) as Message[]
    const pending = async (client = first) =>
      (await (await client.request("/permission")).json()) as { id: string; sessionID: string }[]
    const userTexts = (rows: Message[]) =>
      rows.filter((row) => row.info.role === "user").map((row) => row.parts.map((part) => part.text ?? "").join(""))
    // After an application restart the window does not reliably render live updates for prompts
    // sent through the API. For the desktop fault the recovery verdict rests on the API and
    // process evidence, and the UI state is recorded as an observation with a screenshot.
    const ui = target !== "desktop"
    const visible = (text: string) =>
      client.page.getByText(text, { exact: false }).first().isVisible().catch(() => false)
    const answer = async (text: string) => {
      if (ui) await expect(client.page.getByText(text, { exact: false })).toHaveCount(1, { timeout: 30000 })
      else ((evidence.ui ??= {}) as Record<string, boolean>)[text.split("-")[0]!] = await visible(text)
    }
    const reply = async (name: RegExp, kind: "reject" | "once") => {
      if (ui || (await client.page.getByRole("button", { name }).first().isVisible().catch(() => false))) {
        await decide(client, name)
        evidence.confirmVia = "ui"
        return
      }
      const [request] = await pending(client)
      expect((await client.request("/permission/" + request!.id + "/reply", { reply: kind })).ok).toBe(true)
      evidence.confirmVia = "api"
      evidence.confirmReason = "应用重启后界面未显示权限弹窗，改用同一权限接口答复"
    }
    const waiting = async () => {
      if (f.events.length > 1) throw Error("unexpected tool output " + String(f.events.at(-1)?.result).slice(0, 250))
      return readFile(file("waiting"), "utf8").catch(() => "")
    }
    await expect
      .poll(waiting, { timeout: 45000 })
      .toMatch(/^\d+/)
      .catch(async (err) => {
        const rows = await messages()
        console.log(
          "model calls",
          f.events.length,
          "rows",
          rows.map((row) => [row.info.role, row.info.error?.name, row.info.error?.data.message.slice(0, 130)]),
        )
        console.log("pending", (await pending()).length)
        throw err
      })
    const shell = Number(await waiting())
    const tree = live()
    const ancestors = [shell]
    const main = app.process().pid!
    while (ancestors.at(-1) !== main && ancestors.length < 10) ancestors.push(tree.get(ancestors.at(-1)!) ?? 0)
    expect(ancestors.at(-1)).toBe(main)
    expect(ancestors.length).toBeGreaterThanOrEqual(4)
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))
    const dsh = ancestors.at(-3)!
    const host = ancestors.at(-2)!
    const command = execFileSync("ps", ["-p", String(dsh), "-o", "command="], { encoding: "utf8" }).trim()
    expect(
      command.startsWith(f.env.OPENCODE_RUNTIME_NODE_BIN + " " + f.env.OPENCODE_RUNTIME_DSH_BIN + " --profile "),
    ).toBe(true)
    const processes = snapshot()
    // The fault must hit the packaged processes of this app, never the test process or another service.
    // In the package the Octo service is the app's own Node utility process.
    const hostCommand = processes.get(host)!.command
    expect(hostCommand).toContain("--utility-sub-type=node.mojom.NodeService")
    expect(hostCommand).toContain(path.resolve(exe, "../../.."))
    expect(hostCommand).toContain(profile)
    expect(processes.get(main)!.command).toContain(exe)
    expect([dsh, host, main]).not.toContain(process.pid)
    const before = await messages()
    evidence.processTreeBefore = ancestors.map((pid) => ({ pid, ...processes.get(pid)! }))

    const stopped = target === "desktop" ? main : target === "service" ? host : dsh
    const gone = ancestors.slice(0, ancestors.indexOf(stopped) + 1)
    const survivors = [main, host, dsh].filter((pid) => !gone.includes(pid))
    if (target === "desktop") {
      const exited = once(app.process(), "exit")
      app.process().kill("SIGKILL")
      await exited
    } else {
      const current = live()
      expect([current.get(dsh), current.get(host)]).toEqual([host, main])
      process.kill(stopped, "SIGKILL")
    }
    const killedAt = Date.now()
    await expect.poll(() => gone.filter((pid) => live().has(pid)), { timeout: 16000 }).toEqual([])
    expect(survivors.every((pid) => live().has(pid))).toBe(true)
    evidence.killed = { pid: stopped, ...processes.get(stopped)! }
    evidence.survivorsAfterKill = survivors

    await writeFile(file("released"), "ok")
    let client: Client = first
    if (target === "desktop") {
      reopened = await start()
      client = await connect(reopened)
    }
    active = client
    await expect
      .poll(
        () =>
          client
            .request("/global/health")
            .then((r) => r.ok)
            .catch(() => false),
        { timeout: 45000 },
      )
      .toBe(true)
    evidence.recoveryMs = Date.now() - killedAt
    // The session page really shows this session, also after an application restart.
    if (ui) await openSession(client, session.id, "H07-APPEND " + f.id)
    else {
      await openSession(client, session.id)
      evidence.uiReopen = (await visible("H07-APPEND " + f.id)) ? "rendered" : "not-rendered"
    }

    // Same call id resubmitted: the interrupted operation must not be replayed blindly.
    await client.request(url, prompt("H07-SAME"))
    await expect.poll(() => f.events.at(-1)?.result, { timeout: 45000 }).toContain("Interrupted operation already submitted")
    expect(f.events.map((e) => e.action)).toEqual(["sh append.sh", "sh append.sh", "done"])
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))
    const after = await messages(client)
    expect(userTexts(after)).toEqual(["H07-APPEND " + f.id, "H07-SAME " + f.id])
    expect(new Set(after.map((row) => row.info.id)).size).toBe(after.length)
    const interrupted = after.find((row) => row.info.role === "assistant")!.parts.find((part) => part.type === "tool")
    expect(interrupted?.state?.status).not.toBe("completed")
    await answer("same-" + f.id)

    // A read-only operation is allowed to run after the recovery.
    await client.request(url, prompt("H07-CHECK"))
    await expect.poll(() => f.events.filter((e) => e.action === "cat result.md").length, { timeout: 45000 }).toBe(1)
    await expect.poll(() => f.events.at(-1)?.action, { timeout: 45000 }).toBe("done")
    // The read-back reflects the real file: one line when the first append landed, none when it did not.
    const readBack = String(f.events.at(-1)?.result)
    if (running) expect(readBack).not.toContain("RUN-" + f.id)
    else expect(readBack).toBe("RUN-" + f.id + "\n")
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))

    // A non-idempotent retry under a new call id must wait for the user instead of executing.
    await client.request(url, prompt("H07-RETRY"))
    await expect.poll(() => pending(client), { timeout: 45000 }).toHaveLength(1)
    expect((await pending(client))[0]!.sessionID).toBe(session.id)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))
    // The model has issued the retry as a third append request, but nothing ran while it waits.
    expect(f.events.filter((e) => e.action === "sh append.sh").map((e) => e.callID)).toEqual([
      "h07_initial_" + f.id,
      "h07_initial_" + f.id,
      "h07_retry_" + f.id,
    ])
    const dialog = client.page.locator('[data-component="permission-dialog"]')
    if (ui) {
      await expect(dialog).toBeVisible({ timeout: 20000 })
      await expect(dialog.locator("button").filter({ hasText: /Allow always|Always allow|始终允许/ })).toHaveCount(0)
      await expect(client.page.getByText(/上次操作中断|interrupted operation/i)).toBeVisible()
    } else {
      evidence.dialogVisible = await dialog.isVisible().catch(() => false)
      evidence.bannerVisible = await client.page
        .getByText(/上次操作中断|interrupted operation/i)
        .first()
        .isVisible()
        .catch(() => false)
    }
    await reply(/^(拒绝|Deny)$/i, "reject")
    await expect
      .poll(() => f.events.some((e) => String(e.result).includes("Previous outcome unknown")), { timeout: 45000 })
      .toBe(true)
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))

    // After the user confirms once, the operation runs exactly once more.
    await client.request(url, prompt("H07-AGAIN"))
    await expect.poll(() => pending(client), { timeout: 45000 }).toHaveLength(1)
    await reply(/^(允许一次|Allow once)$/i, "once")
    await expect.poll(() => writes(), { timeout: 45000 }).toBe(expectedWrites(running ? 1 : 2))
    await expect.poll(() => f.events.at(-1)?.action, { timeout: 45000 }).toBe("done")
    expect(f.events.at(-2)?.callID).toBe("h07_again_" + f.id)
    expect(await writes()).toBe(expectedWrites(running ? 1 : 2))

    const final = await messages(client)
    expect(userTexts(final)).toEqual(
      ["H07-APPEND", "H07-SAME", "H07-CHECK", "H07-RETRY", "H07-AGAIN"].map((stage) => stage + " " + f.id),
    )
    expect(new Set(final.map((row) => row.info.id)).size).toBe(final.length)
    await answer("again-" + f.id)
    if (!ui) {
      // Reload once and record what the window renders from history; this is an observation.
      await client.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {})
      await settleApp(client)
      await openSession(client, session.id)
      const texts = ["H07-APPEND", "H07-SAME", "H07-CHECK", "H07-RETRY", "H07-AGAIN", "same", "check", "retry", "again"]
      evidence.uiHistory = Object.fromEntries(
        await Promise.all(texts.map(async (text) => [text, await visible(text + (text.startsWith("H07") ? " " : "-") + f.id)])),
      )
    }

    const currentMain = (reopened ?? app).process().pid!
    const liveTree = live()
    const after2 = snapshot()
    const executors = [...after2].filter(([, proc]) => proc.command.trim().endsWith(command))
    expect(executors).toHaveLength(1)
    expect(executors.filter(([pid]) => liveTree.get(liveTree.get(pid)!) === currentMain)).toHaveLength(1)
    expect(gone.filter((pid) => liveTree.has(pid))).toEqual([])
    evidence.executors = executors.map(([pid, proc]) => ({ pid, ...proc }))
    evidence.processTreeAfter = [...after2]
      .filter(([pid]) => ancestors.includes(pid) || executors.some(([executor]) => executor === pid))
      .map(([pid, proc]) => ({ pid, ...proc }))
    evidence.events = f.events
    evidence.writes = await writes()
    evidence.sessionBefore = before
    evidence.sessionAfter = final
    evidence.oldGone = true
    evidence.node = f.nodeVersion
    evidence.dsh = f.actual
    evidence.sha256 = createHash("sha256").update(archive).digest("hex")
    await client.page.screenshot({ path: info.outputPath("session.png") }).catch(() => {})
    console.log(
      JSON.stringify({
        target,
        window: faultWindow,
        oldGone: true,
        executors: executors.length,
        recoveryMs: evidence.recoveryMs,
        writes: running ? 1 : 2,
        node: f.nodeVersion,
        dsh: f.actual,
        recovered: true,
      }),
    )
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    evidence.pageUrl = active?.page.url()
    await active?.page.screenshot({ path: info.outputPath("failure.png") }).catch(() => {})
    throw error
  } finally {
    await writeFile(file("released"), "ok").catch(() => {})
    if (reopened) await closeApp(reopened)
    await closeApp(app)
    // The output directory only exists once the runner has something to write into it.
    const traces = await readdir(info.outputDir, { recursive: true })
      .then((names) => names.filter((name) => name.endsWith(".zip")))
      .catch(() => [] as string[])
    evidence.traces = traces
    evidence.failure = failure?.message ?? null
    await writeFile(info.outputPath("h18.json"), JSON.stringify(evidence, null, 2))
    await record(info, {
      executor,
      status: failure ? "failed" : "passed",
      reason: failure?.message,
      startedAt,
      evidence: ["h18.json", "trace*.zip"],
      head: process.env.OCTO_HEAD ?? "",
    }).catch((error) => {
      console.error("variant record failed", error)
      if (!failure) throw error
    })
    await f.close()
  }
})
