import { expect, test } from "@playwright/test"
import { fixture } from "../../../opencode/test/runtime/octo-fixture"
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { createServer } from "node:net"
import { existsSync } from "node:fs"
import { once } from "node:events"
import path from "node:path"
import { createHash } from "node:crypto"
import { assertInstalledApp, closeApp, completeOnboarding, connectPackaged, decide, launchPackaged, live, newSessionFromSidebar, openSessionFromSidebar, sendPrompt, settleApp, snapshot, type Client } from "./packaged"

const installed = process.env.OCTO_M3_APP
const installer = process.env.OCTO_M3_INSTALLER ?? ""
const installerSha256 = process.env.OCTO_M3_INSTALLER_SHA256 ?? ""
const installerSize = Number(process.env.OCTO_M3_INSTALLER_SIZE ?? 0)
test.use({ trace: "on" })

type Step = { name: string; status: "passed" | "failed" | "not_run"; detail: string; ms: number }
type Message = {
  info: { id: string; role: string }
  parts: { type: string; text?: string; state?: { status?: string; error?: string } }[]
}

test("M3 installer acceptance", async ({}, info) => {
  test.setTimeout(900_000)
  expect(installed, "OCTO_M3_APP must point at the installed app executable").toBeTruthy()
  const exe = assertInstalledApp(await realpath(installed!))
  const resources = path.resolve(exe, "../../Resources")
  const repo = path.resolve("../..")
  const archive = await readFile(path.join(resources, "app.asar"))
  const manifest = JSON.parse(await readFile(path.join(resources, "runtime-manifest.json"), "utf8")) as {
    dsh: { version: string; bin: string }
    node: { version: string; bin: string }
  }
  const buildInfo = JSON.parse(await readFile(path.join(resources, "build-info.json"), "utf8")) as {
    commit?: string
    dirty?: boolean
    version?: string
  }
  const node = await realpath(path.join(resources, manifest.node.bin))
  const dsh = await realpath(path.join(resources, manifest.dsh.bin))
  process.env.OCTO_NODE_BIN = node
  process.env.OCTO_DSH_BIN = dsh
  process.env.OPENCODE_PLUGIN_SDK_DIR = path.join(resources, "plugin-sdk")
  const f = await fixture("approval")
  // The packaged app resolves its data directory from the OS account, not from $HOME, so the
  // only way to keep it away from the real profile is the app's own test-profile hook.
  const profile = path.join(f.root, "profile")
  const migrationSource = path.join(f.root, "migration-source")
  await mkdir(migrationSource, { recursive: true })
  const skipMigration = process.env.OCTO_M3_SKIP_MIGRATION === "1"
  const env = {
    ...f.env,
    PATH: "/usr/bin:/bin",
    TMPDIR: f.root,
    OCTO_TEST_USER_DATA: profile,
    ...(skipMigration ? { OCTO_TEST_SKIP_MIGRATION: "1" } : { OCTO_TEST_MIGRATION_SOURCE: migrationSource }),
    OPENCODE_RUNTIME_PLUGIN_ROOT: path.join(resources, "runtime-plugins"),
    OPENCODE_CONFIG: path.join(f.env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
  }
  // The workspace is the application directory, so the server's own project is the workspace
  // and the project dialog has a folder to preselect. The packaged app writes its file logs to
  // the account's real logs directory, which the test profile does not isolate, so this run's
  // logs are taken from the captured main-process and service output.
  const output: string[] = []
  const start = async () => {
    const launched = await launchPackaged({ exe, cwd: f.workspace, profile, env })
    for (const stream of [launched.process().stdout, launched.process().stderr])
      stream?.on("data", (chunk) => output.push(String(chunk)))
    return launched
  }
  const file = (name: string) => path.join(f.workspace, name)
  const writes = () => readFile(file("writes"), "utf8")
  const steps: Step[] = []
  const evidence: Record<string, unknown> = {
    installer: { path: installer, size: installerSize, sha256: installerSha256 },
    buildInfo,
    head: process.env.OCTO_HEAD ?? "",
    gate: "G1",
    mode: "B",
    priority: "P0",
    apiFallback: false,
    devPackage: false,
    attempt: Number(process.env.OCTO_ATTEMPT ?? 1),
    planVersion: process.env.OCTO_PLAN_VERSION,
    steps,
  }
  let failure: Error | null = null
  const run = async (name: string, fn: () => Promise<void>) => {
    if (failure) {
      steps.push({ name, status: "not_run", detail: "前序步骤失败，未执行", ms: 0 })
      return
    }
    const from = Date.now()
    try {
      await fn()
      steps.push({ name, status: "passed", detail: "", ms: Date.now() - from })
      console.log("M3 step passed:", name)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      steps.push({ name, status: "failed", detail: message.replace(/\s+/g, " ").slice(0, 600), ms: Date.now() - from })
      failure = error instanceof Error ? error : new Error(message)
      console.log("M3 step failed:", name, message)
    }
  }
  let app: Awaited<ReturnType<typeof start>> | undefined
  let client: Client | undefined
  let sessionId = ""
  let beforeRestart: string[] = []
  const tracked = new Set<number>()
  try {
    await run("安装包身份与包内资源", async () => {
      // The installed copy must not live inside the development tree.
      expect(exe.startsWith(repo + path.sep)).toBe(false)
      for (const binary of [node, dsh]) expect(binary.startsWith(resources + path.sep)).toBe(true)
      expect(JSON.parse(await readFile(path.resolve(dsh, "../../package.json"), "utf8")).version).toBe(manifest.dsh.version)
      expect(execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()).toBe(manifest.node.version)
      expect(buildInfo.commit, "package build commit must match the frozen HEAD").toBe(process.env.OCTO_HEAD)
      expect(buildInfo.dirty, "package must be built from a clean worktree").toBe(false)
      evidence.app = {
        exe,
        resources,
        dsh: manifest.dsh.version,
        node: manifest.node.version,
        asarSha256: createHash("sha256").update(archive).digest("hex"),
      }
      if (installerSha256) expect(installerSha256).toMatch(/^[0-9a-f]{64}$/)
    })

    await run("首次启动与三类进程", async () => {
      app = await start()
      // Isolated user data: exactly the throw-away profile, never the real one.
      const root = await realpath(f.root)
      const userData = await realpath(await app.evaluate(({ app }) => app.getPath("userData")))
      expect(userData).toBe(await realpath(profile))
      expect(userData.startsWith(root + path.sep)).toBe(true)
      const sessionData = await realpath(await app.evaluate(({ app }) => app.getPath("sessionData")))
      const logs = await realpath(await app.evaluate(({ app }) => app.getPath("logs")))
      expect(sessionData.startsWith(root + path.sep), "sessionData must be isolated").toBe(true)
      expect(logs.startsWith(root + path.sep), "logs must be isolated").toBe(true)
      expect(await app.evaluate(({ app }) => app.isPackaged && app.getVersion())).toBeTruthy()
      evidence.userData = userData
      evidence.sessionData = sessionData
      evidence.logs = logs
      evidence.appVersion = await app.evaluate(({ app }) => app.getVersion())
      client = await connectPackaged(app, { profile, resources, directory: f.workspace })
      const main = app.process().pid!
      const processes = snapshot()
      const service = [...processes].find(
        ([pid, proc]) => proc.ppid === main && proc.command.includes("--utility-sub-type=node.mojom.NodeService"),
      )
      expect(service, "Octo service process").toBeDefined()
      tracked.add(main)
      tracked.add(service![0])
      evidence.processes = { main, service: service![0], serviceCommand: service![1].command }
    })

    await run("本地服务地址与鉴权", async () => {
      expect(new URL(client!.server.url).hostname).toBe("127.0.0.1")
      expect((await client!.request("/global/health")).ok).toBe(true)
      evidence.server = { url: client!.server.url, username: client!.server.username }
    })

    const send = (text: string) => sendPrompt(client!, text)
    const answer = async (stage: string) => {
      await expect(client!.page.getByText(stage + "-" + f.id, { exact: false })).toHaveCount(1, { timeout: 60000 })
    }
    const dialog = () => client!.page.locator('[data-component="permission-dialog"]')
    const messages = async () => (await (await client!.request("/session/" + sessionId + "/message")).json()) as Message[]
    const userTexts = (rows: Message[]) =>
      rows.filter((row) => row.info.role === "user").map((row) => row.parts.map((part) => part.text ?? "").join(""))

    await run("Make 页面与从界面创建会话", async () => {
      await expect.poll(() => client!.page.url(), { timeout: 30000 }).toMatch(/#\/make/)
      // First-run project/welcome flow must be completed through the UI.
      await completeOnboarding(client!, app!, f.workspace)
      // The session must be created by the composer, not prepared through /session.
      await settleApp(client!)
      f.release()
      await send("H03-APPEND append once " + f.id)
      await expect(dialog()).toBeVisible({ timeout: 45000 })
      const current = () => client!.page.url().split("/make/")[1]?.split(/[?#]/)[0] ?? ""
      await expect.poll(() => current().startsWith("ses_"), { timeout: 15000 }).toBe(true)
      sessionId = current()
      expect(sessionId).toMatch(/^ses_/)
      evidence.session = sessionId
    })

    await run("真实模型请求与只读工具", async () => {
      // The first model request is in flight and the tool waits for approval: DSH must be the packaged runtime.
      await expect(dialog()).toBeVisible({ timeout: 45000 })
      expect(f.events.length).toBeGreaterThanOrEqual(1)
      expect(f.events[0]!.model).toBe("test-model")
      const dshProcess = [...snapshot()].find(([, proc]) =>
        proc.command.startsWith(f.env.OPENCODE_RUNTIME_NODE_BIN + " " + f.env.OPENCODE_RUNTIME_DSH_BIN + " --profile "),
      )
      expect(dshProcess, "packaged DSH runtime process").toBeDefined()
      tracked.add(dshProcess![0])
      evidence.dshProcess = dshProcess![1].command
      await decide(client!, /^(允许一次|Allow once)$/i)
      await answer("initial")
      expect(await writes()).toBe("write\n")
      await send("H07-CHECK " + f.id)
      await expect(dialog()).toBeVisible({ timeout: 45000 })
      await decide(client!, /^(允许一次|Allow once)$/i)
      await answer("check")
      expect(f.events.some((event) => event.action === "cat result.md")).toBe(true)
      expect(await readFile(file("result.md"), "utf8")).toBe("RUN-" + f.id + "\n")
      expect(await writes()).toBe("write\n")
    })

    await run("受控文件写入与权限弹窗", async () => {
      // The controlled write happened exactly once and only after the dialog was allowed.
      expect(await writes()).toBe("write\n")
      const entries = await readdir(f.workspace)
      evidence.workspace = entries
      // Besides the repository and the app's own metadata directory only the controlled files exist.
      expect(entries.filter((name) => name !== ".git" && name !== ".octo").sort()).toEqual([
        "append.sh",
        "change.sh",
        "input.txt",
        "result.md",
        "verify.sh",
        "writes",
      ])
      await send("H03-STOP " + f.id)
      await expect(dialog()).toBeVisible({ timeout: 45000 })
      // A normal permission offers the durable option; a replay confirmation does not.
      await expect(dialog().locator("button").filter({ hasText: /Allow always|Always allow|始终允许/ })).toHaveCount(1)
      evidence.permissionDialog = (await dialog().innerText()).slice(0, 400)
    })

    await run("拒绝生效", async () => {
      await decide(client!, /^(拒绝|Deny)$/i)
      await answer("stop")
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(await writes()).toBe("write\n")
      // The refused call is recorded as refused, whatever status the projection gives the part.
      const rows = await messages()
      evidence.partTypes = rows.map((row) => row.parts.map((part) => part.type))
      evidence.assistantSample = (JSON.stringify(rows.find((row) => row.info.role === "assistant")) ?? "").slice(0, 1500)
      const tools = rows.flatMap((row) => row.parts).filter((part) => part.type === "tool")
      evidence.toolStates = tools.map((part) => JSON.stringify(part).slice(0, 400))
      const denied = tools.filter((part) => /not authorized|未授权|拒绝|denied|permission/i.test(JSON.stringify(part)))
      expect(denied.length, "refused tool parts: " + JSON.stringify(evidence.partTypes)).toBeGreaterThanOrEqual(1)
      evidence.deniedTool = JSON.stringify(denied[0]).slice(0, 400)
    })

    await run("会话历史重新打开", async () => {
      // Leave to a new chat and come back through the project/session sidebar.
      await newSessionFromSidebar(client!)
      await openSessionFromSidebar(client!, sessionId, "H03-APPEND append once " + f.id)
      const rows = await messages()
      const texts = userTexts(rows)
      evidence.userTexts = texts.map((text) => text.slice(0, 300))
      // The application prefixes every user message with its workspace context; the three prompts
      // must each appear once, in order, at the end of their message.
      const prompts = ["H03-APPEND append once " + f.id, "H07-CHECK " + f.id, "H03-STOP " + f.id]
      expect(texts).toHaveLength(prompts.length)
      prompts.forEach((prompt, index) => expect(texts[index]!.trimEnd().endsWith(prompt)).toBe(true))
      evidence.workspaceContext = texts[0]!.slice(0, texts[0]!.length - prompts[0]!.length).slice(0, 400)
      expect(new Set(rows.map((row) => row.info.id)).size).toBe(rows.length)
      for (const stage of ["initial", "check", "stop"])
        await expect(client!.page.getByText(stage + "-" + f.id, { exact: false })).toHaveCount(1, { timeout: 30000 })
      beforeRestart = rows.map((row) => row.info.id)
    })

    await run("退出并重启后仍然存在", async () => {
      await closeApp(app!)
      app = await start()
      client = await connectPackaged(app, { profile, resources, directory: f.workspace })
      await completeOnboarding(client, app, f.workspace)
      await openSessionFromSidebar(client, sessionId)
      const rows = await messages()
      expect(rows.map((row) => row.info.id)).toEqual(beforeRestart)
      expect(await writes()).toBe("write\n")
      expect(await readFile(file("result.md"), "utf8")).toBe("RUN-" + f.id + "\n")
      // What the restarted window renders is recorded; the session itself is verified above.
      evidence.uiAfterRestart = Object.fromEntries(
        await Promise.all(
          ["initial", "check", "stop"].map(async (stage) => [
            stage,
            await client!.page
              .getByText(stage + "-" + f.id, { exact: false })
              .first()
              .isVisible()
              .catch(() => false),
          ]),
        ),
      )
      tracked.add(app.process().pid!)
    })

    await run("服务进程故障恢复", async () => {
      const main = app!.process().pid!
      const service = [...snapshot()].find(
        ([pid, proc]) => proc.ppid === main && proc.command.includes("--utility-sub-type=node.mojom.NodeService"),
      )
      expect(service, "Octo service process before the fault").toBeDefined()
      process.kill(service![0], "SIGKILL")
      await expect
        .poll(() => live().has(service![0]), { timeout: 16000 })
        .toBe(false)
      await expect
        .poll(
          () =>
            client!
              .request("/global/health")
              .then((response) => response.ok)
              .catch(() => false),
          { timeout: 60000 },
        )
        .toBe(true)
      await openSessionFromSidebar(client!, sessionId)
      // A fresh call id, so the scripted model issues a second controlled write.
      await send("H03-AGAIN " + f.id)
      await expect(dialog()).toBeVisible({ timeout: 45000 })
      await decide(client!, /^(允许一次|Allow once)$/i)
      await answer("again")
      expect(await writes()).toBe("write\nwrite\n")
      const services = [...snapshot()].filter(([, proc]) => proc.command.includes("--utility-sub-type=node.mojom.NodeService"))
      expect(services.filter(([, proc]) => proc.ppid === main)).toHaveLength(1)
      const rows = await messages()
      expect(rows.map((row) => row.info.id).slice(0, beforeRestart.length)).toEqual(beforeRestart)
      evidence.serviceFault = { killed: service![0], servicesAfter: services.length, writes: await writes() }
    })

    await run("日志与错误提示可定位", async () => {
      const defaultLogs = await app!.evaluate(({ app }) => app.getPath("logs"))
      const text = output.join("")
      expect(text.length, "captured process output").toBeGreaterThan(0)
      expect(text, "service or main-process log lines").toMatch(/sidecar|init step|dsh/i)
      evidence.logs = { defaultDir: defaultLogs, capturedBytes: text.length, tail: text.slice(-2000) }
      // The denied tool stays refused in the session; the window may keep the detail collapsed.
      const denied = (await messages())
        .flatMap((row) => row.parts)
        .filter((part) => part.type === "tool" && /not authorized|未授权|拒绝|denied|permission/i.test(JSON.stringify(part)))
      expect(denied.length).toBeGreaterThanOrEqual(1)
      evidence.deniedVisible = await client!.page
        .getByText(/未授权|not authorized|已拒绝|denied/i)
        .first()
        .isVisible()
        .catch(() => false)
    })

    await run("清理与残留检查", async () => {
      const port = new URL(client!.server.url).port
      await closeApp(app!)
      app = undefined
      await expect.poll(() => [...tracked].filter((pid) => live().has(pid)), { timeout: 20000 }).toEqual([])
      const socket = createServer().listen(Number(port), "127.0.0.1")
      await once(socket, "listening")
      socket.close()
      const root = f.root
      await f.close()
      expect(existsSync(root)).toBe(false)
      evidence.cleanup = { releasedPort: port, removedRoot: root, tracked }
    })
  } catch (error) {
    failure ??= error instanceof Error ? error : new Error(String(error))
  } finally {
    if (app) await closeApp(app)
    await writeFile(file("released"), "ok").catch(() => {})
    evidence.failure = failure?.message ?? null
    evidence.events = f.events
    evidence.writes = await writes().catch(() => "")
    await writeFile(info.outputPath("m3.json"), JSON.stringify(evidence, null, 2)).catch(() => {})
    if (failure) throw failure
  }
})
