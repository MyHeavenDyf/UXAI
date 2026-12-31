import { expect, test } from "@playwright/test"
import { fixture } from "../../../opencode/test/runtime/octo-fixture"
import { readFile, readdir, realpath, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { once } from "node:events"
import { createHash } from "node:crypto"
import { record } from "./report"
import { assertInstalledApp, closeApp, completeOnboarding, connectPackaged, decide, launchPackaged, live, openSessionFromSidebar, sendPrompt, settleApp, snapshot, type Client } from "./packaged"

const target = process.env.OCTO_H18_TARGET ?? "desktop"
const running = process.env.OCTO_H18_RUNNING === "1"
const faultWindow = running ? "running" : "before-ack"
const repeat = process.env.OCTO_REPEAT_ID ?? "r1"
const executor = `packaged:H18:${target}:${faultWindow}:${repeat}`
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
  // Formal H18 must run the installed copy; the development bundle is not admissible evidence.
  const installed = process.env.OCTO_INSTALLED_APP
  if (!installed) throw new Error("OCTO_INSTALLED_APP is required for formal H18 (install the package first)")
  const exe = assertInstalledApp(await realpath(installed))
  const archive = await readFile(path.resolve(exe, "../../Resources/app.asar"))
  expect(archive.includes("OCTO_TEST_USER_DATA") && archive.includes("OCTO_TEST_SKIP_MIGRATION")).toBe(true)
  const resources = path.resolve(exe, "../../Resources")
  const buildInfo = JSON.parse(await readFile(path.join(resources, "build-info.json"), "utf8")) as {
    commit?: string
    dirty?: boolean
  }
  expect(buildInfo.commit, "package build commit must match the frozen HEAD").toBe(process.env.OCTO_HEAD)
  expect(buildInfo.dirty, "package must be built from a clean worktree").toBe(false)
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
        ...(process.env.OCTO_H18_MIGRATION === "1" ? {} : { OCTO_TEST_SKIP_MIGRATION: "1" }),
        OPENCODE_RUNTIME_PLUGIN_ROOT: path.resolve(exe, "../../Resources/runtime-plugins"),
        OPENCODE_CONFIG: path.join(f.env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
      },
    })
  const connect = async (app: Awaited<ReturnType<typeof start>>) => {
    const client = await connectPackaged(app, { profile, resources, directory: f.workspace })
    const root = await realpath(f.root)
    const sessionData = await realpath(await app.evaluate(({ app }) => app.getPath("sessionData")))
    const logs = await realpath(await app.evaluate(({ app }) => app.getPath("logs")))
    expect(sessionData.startsWith(root + path.sep), "sessionData must be isolated").toBe(true)
    expect(logs.startsWith(root + path.sep), "logs must be isolated").toBe(true)
    return client
  }
  const file = (name: string) => path.join(f.workspace, name)
  const writes = () => readFile(file("writes"), "utf8")
  const expectedWrites = (count: number) => "write\n".repeat(count)
  const app = await start()
  const startedAt = Date.now()
  const evidence: Record<string, unknown> = {
    target,
    window: faultWindow,
    executor,
    repeat,
    head: process.env.OCTO_HEAD ?? "",
    buildInfo,
    packageSha256: process.env.OCTO_INSTALLER_SHA256 ?? null,
    model: "test-model",
    gate: "G2",
    mode: "B",
    priority: "P0",
    attempt: Number(process.env.OCTO_ATTEMPT ?? 1),
    planVersion: process.env.OCTO_PLAN_VERSION,
  }
  let failure: Error | null = null
  let reopened: Awaited<ReturnType<typeof start>> | undefined
  let active: Client | undefined
  try {
    const first = await connect(app)
    active = first
    await completeOnboarding(first, app, f.workspace)
    await settleApp(first)
    f.release()
    // The session and the first prompt must be created through the UI, not /session.
    await sendPrompt(first, "H07-APPEND " + f.id)
    const currentSession = (client: Client) => client.page.url().split("/make/")[1]?.split(/[?#]/)[0] ?? ""
    await expect.poll(() => currentSession(first).startsWith("ses_"), { timeout: 15000 }).toBe(true)
    const sessionId = currentSession(first)
    const messages = async (client = first) =>
      (await (await client.request("/session/" + sessionId + "/message")).json()) as Message[]
    const pending = async (client = first) =>
      (await (await client.request("/permission")).json()) as { id: string; sessionID: string }[]
    const userTexts = (rows: Message[]) =>
      rows.filter((row) => row.info.role === "user").map((row) => row.parts.map((part) => part.text ?? "").join(""))
    const answer = async (text: string) => {
      await expect(client.page.getByText(text, { exact: false })).toHaveCount(1, { timeout: 30000 })
    }
    const reply = async (name: RegExp) => {
      await decide(client, name)
      evidence.confirmVia = "ui"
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
      await completeOnboarding(client, reopened, f.workspace)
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
    await openSessionFromSidebar(client, sessionId, "H07-APPEND " + f.id)
    evidence.uiReopen = "rendered"

    // Same call id resubmitted: the interrupted operation must not be replayed blindly.
    await sendPrompt(client, "H07-SAME " + f.id)
    await expect.poll(() => f.events.at(-1)?.result, { timeout: 45000 }).toContain("Interrupted operation already submitted")
    expect(f.events.map((e) => e.action)).toEqual(["sh append.sh", "sh append.sh", "done"])
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))
    const after = await messages(client)
    const afterTexts = userTexts(after)
    expect(afterTexts).toHaveLength(2)
    expect(afterTexts[0]!.trimEnd().endsWith("H07-APPEND " + f.id)).toBe(true)
    expect(afterTexts[1]!.trimEnd().endsWith("H07-SAME " + f.id)).toBe(true)
    expect(new Set(after.map((row) => row.info.id)).size).toBe(after.length)
    const interrupted = after.find((row) => row.info.role === "assistant")!.parts.find((part) => part.type === "tool")
    expect(interrupted?.state?.status).not.toBe("completed")
    await answer("same-" + f.id)

    // A read-only operation is allowed to run after the recovery.
    await sendPrompt(client, "H07-CHECK " + f.id)
    await expect.poll(() => f.events.filter((e) => e.action === "cat result.md").length, { timeout: 45000 }).toBe(1)
    await expect.poll(() => f.events.at(-1)?.action, { timeout: 45000 }).toBe("done")
    // The read-back reflects the real file: one line when the first append landed, none when it did not.
    const readBack = String(f.events.at(-1)?.result)
    if (running) expect(readBack).not.toContain("RUN-" + f.id)
    else expect(readBack).toBe("RUN-" + f.id + "\n")
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))

    // A non-idempotent retry under a new call id must wait for the user instead of executing.
    await sendPrompt(client, "H07-RETRY " + f.id)
    await expect.poll(() => pending(client), { timeout: 45000 }).toHaveLength(1)
    expect((await pending(client))[0]!.sessionID).toBe(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))
    // The model has issued the retry as a third append request, but nothing ran while it waits.
    expect(f.events.filter((e) => e.action === "sh append.sh").map((e) => e.callID)).toEqual([
      "h07_initial_" + f.id,
      "h07_initial_" + f.id,
      "h07_retry_" + f.id,
    ])
    const dialog = client.page.locator('[data-component="permission-dialog"]')
    await expect(dialog).toBeVisible({ timeout: 20000 })
    await expect(dialog.locator("button").filter({ hasText: /Allow always|Always allow|始终允许/ })).toHaveCount(0)
    await expect(client.page.getByText(/上次操作中断|interrupted operation/i)).toBeVisible()
    evidence.dialogVisible = true
    evidence.bannerVisible = true
    await reply(/^(拒绝|Deny)$/i)
    await expect
      .poll(() => f.events.some((e) => String(e.result).includes("Previous outcome unknown")), { timeout: 45000 })
      .toBe(true)
    expect(await writes()).toBe(expectedWrites(running ? 0 : 1))

    // After the user confirms once, the operation runs exactly once more.
    await sendPrompt(client, "H07-AGAIN " + f.id)
    await expect.poll(() => pending(client), { timeout: 45000 }).toHaveLength(1)
    await reply(/^(允许一次|Allow once)$/i)
    await expect.poll(() => writes(), { timeout: 45000 }).toBe(expectedWrites(running ? 1 : 2))
    await expect.poll(() => f.events.at(-1)?.action, { timeout: 45000 }).toBe("done")
    expect(f.events.at(-2)?.callID).toBe("h07_again_" + f.id)
    expect(await writes()).toBe(expectedWrites(running ? 1 : 2))

    const final = await messages(client)
    const finalTexts = userTexts(final)
    const stages = ["H07-APPEND", "H07-SAME", "H07-CHECK", "H07-RETRY", "H07-AGAIN"]
    expect(finalTexts).toHaveLength(stages.length)
    stages.forEach((stage, index) => expect(finalTexts[index]!.trimEnd().endsWith(stage + " " + f.id)).toBe(true))
    expect(new Set(final.map((row) => row.info.id)).size).toBe(final.length)
    await answer("again-" + f.id)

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
      head: process.env.OCTO_HEAD ?? "",
      startedAt,
      packageSha256: process.env.OCTO_INSTALLER_SHA256,
      model: "test-model",
      outcomes: [
        {
          variant: target + "-" + faultWindow,
          status: failure ? "failed" : "passed",
          reason: failure?.message,
          evidence: ["h18.json", "trace*.zip"],
          // U16 is asserted through the visible banner, dialog and retry/deny entries above.
          dimensions: { functional: failure ? "fail" : "pass", content: "n/a", operability: failure ? "fail" : "pass", visual: "n/a", sideEffects: failure ? "fail" : "pass" },
          uiFindings: [],
          screenshots: ["session.png"],
        },
      ],
    }).catch((error) => {
      console.error("variant record failed", error)
      if (!failure) throw error
    })
    await f.close()
  }
})
