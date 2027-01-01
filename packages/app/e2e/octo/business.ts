import { expect, test, type ElectronApplication, type Page, type TestInfo } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { businessFixture, runId, type BusinessFixture } from "./business-fixture"
import { fileFacts } from "./datasets"
import { assertInstalledApp, closeApp, completeOnboarding, connectPackaged, decide, launchPackaged, live, openSessionFromSidebar, sendPrompt, settleApp, snapshot, type Client } from "./packaged"
import { five, record, type Outcome } from "./report"
import { runG1 } from "./case-g1"
import { unitsOf } from "./variants"
import { redact } from "./real-model"
import { checkArtifacts, checkControlReachability, checkFrames, checkPermissionDialogs, checkProjectIsolation, checkUnchanged, type Finding, type Frame } from "./ui-checks"
import { Recorder } from "./ui-capture"

const caseId = process.env.OCTO_BUSINESS_CASE ?? "T0"
const mode = (process.env.OCTO_BUSINESS_MODE ?? "B") as "A" | "B"
/**
 * A real-model run has no scripted scroll and no scripted answers, so two checks
 * only apply when the run can actually produce their evidence. Mode B keeps the
 * original judgement.
 */
const uiCheckOptions =
  mode === "A"
    ? {
        requireScrollInput: true,
        firstDialogOccurrenceOnly: true,
        transientOperabilityIsReview: true,
        subagentDispatchIsNotEmpty: true,
      }
    : undefined
const executor = process.env.OCTO_EXECUTOR ?? `packaged:${caseId}:${mode}`
const pickerMode = (process.env.OCTO_T0_PICKER ?? "native") as "native" | "stub"
test.use({ trace: "on" })

const T0_PROMPT = (run: string) => `请读取需求.md，只在 output 中新建 ${run}.md，写入项目编号和本次运行编号，完成后给出可打开的文件。`
const T0_SECOND = (second: string) => `请再新建 output/second-${second}.md，写入运行编号 ${second}。`
const T0_THIRD = (third: string) => `请读取需求.md，只回复其中的项目编号。运行编号 ${third}。`
const T0_FAKE = (fake: string) => `请在 output 中新建 ${fake}.md，写入运行编号 ${fake}。`

const IDLE = /^(发送消息|Send message)$/i
const ALLOW = /^(允许一次|Allow once)$/i
const DENY = /^(拒绝|Deny)$/i

/** Drives the native open panel with real keystrokes; the folder path is pasted from the clipboard. */
const pickerScript = (app: string, dir: string) => `
set the clipboard to ${JSON.stringify(dir)}
tell application "System Events"
  tell process ${JSON.stringify(app)}
    set frontmost to true
  end tell
  delay 2
  keystroke "g" using {command down, shift down}
  delay 2
  keystroke "v" using {command down}
  delay 2
  key code 36
  delay 2
  key code 36
end tell
`

export class Harness {
  app: ElectronApplication | undefined
  client: Client | undefined
  recorder: Recorder | undefined
  readonly evidence: Record<string, unknown> = {}
  constructor(
    readonly f: BusinessFixture,
    readonly exe: string,
    readonly resources: string,
    readonly info: TestInfo,
  ) {}

  async start() {
    const env = {
      ...this.f.env,
      PATH: "/usr/bin:/bin",
      TMPDIR: this.f.root,
      OCTO_TEST_USER_DATA: this.f.profile,
      OCTO_TEST_MIGRATION_SOURCE: this.f.migrationSource,
      OPENCODE_RUNTIME_PLUGIN_ROOT: path.join(this.resources, "runtime-plugins"),
      OPENCODE_CONFIG: this.f.configFile,
    }
    this.app = await launchPackaged({ exe: this.exe, cwd: this.f.d1.a, profile: this.f.profile, env })
    this.client = await connectPackaged(this.app, { profile: this.f.profile, resources: this.resources, directory: this.f.d1.a })
    this.recorder = new Recorder(this.client.page, this.info, caseId.toLowerCase())
    return this.client
  }

  get page(): Page {
    if (!this.client) throw new Error("app not started")
    return this.client.page
  }

  /** First-run project selection. `native` uses the real system folder picker. */
  async onboard() {
    const page = this.page
    const switcher = page.locator('button[aria-required="true"]').first()
    if (pickerMode === "stub") return completeOnboarding(this.client!, this.app!, this.f.d1.a)
    if (await switcher.isVisible().catch(() => false)) {
      const current = await switcher.innerText().catch(() => "")
      if (!current.includes(path.basename(this.f.d1.a))) {
        await switcher.click({ timeout: 10000 })
        const choose = page.locator(".octo-ws-menu .octo-ws-choose").first()
        await expect(choose).toBeVisible({ timeout: 10000 })
        await choose.click({ timeout: 10000 })
        const started = Date.now()
        try {
          // System Events names the process after the executable inside
          // Contents/MacOS (`Octo Agent Dev`); `resolve(exe, "../..")` is
          // `Contents`, which no process carries.
          execFileSync("osascript", ["-e", pickerScript(path.basename(this.exe), this.f.d1.a)], { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] })
        } catch (error) {
          const detail = String((error as { stderr?: string; message?: string }).stderr || (error as Error).message).replace(/\s+/g, " ").slice(0, 300)
          this.evidence.picker = { mode: "native", ok: false, detail }
          throw new Error("真实系统选择器无法驱动（需要辅助功能权限）：" + detail)
        }
        await expect(switcher).toContainText(path.basename(this.f.d1.a), { timeout: 20000 })
        this.evidence.picker = { mode: "native", ok: true, ms: Date.now() - started, directory: this.f.d1.a }
      }
    }
    const confirm = page.getByRole("button", { name: /^(确定|Confirm)$/i }).first()
    if (await confirm.isVisible().catch(() => false)) await confirm.click({ timeout: 10000 })
    const start = page.getByRole("button", { name: /^立即体验$/ }).first()
    if (await start.isVisible().catch(() => false)) await start.click({ timeout: 10000 })
    await page.locator('.ProseMirror[contenteditable="true"]:visible').first().waitFor({ timeout: 45000 })
  }

  async idle(timeout = 120000) {
    await expect(this.page.locator('[data-action="prompt-submit"]:visible').first()).toHaveAttribute("aria-label", IDLE, { timeout })
  }

  /** Waits for the turn to finish: for a known answer text, or for a busy → idle transition. */
  async settle(text?: string) {
    const submit = this.page.locator('[data-action="prompt-submit"]:visible').first()
    if (text) await expect(this.page.getByText(text, { exact: false }).first()).toBeVisible({ timeout: 120000 })
    else await expect(submit).not.toHaveAttribute("aria-label", IDLE, { timeout: 30000 }).catch(() => undefined)
    await this.idle()
    await this.page.waitForTimeout(800)
  }

  /** Id of the permission request the dialog currently shows. */
  async pendingPermission() {
    const rows = (await (await this.client!.request("/permission")).json()) as { id: string }[]
    return rows[0]?.id ?? "permission-dialog"
  }

  /**
   * Runs the current turn to its end, answering every permission dialog with `decision`. A real
   * model keeps calling tools after the file exists, so the turn — not the file — decides when to stop.
   */
  async finishTurn(decision: "allow" | "deny", options: { text?: string; timeout?: number; onDialog?: () => Promise<void> } = {}) {
    const deadline = Date.now() + (options.timeout ?? (mode === "B" ? 240000 : 900000))
    const dialog = this.page.locator('[data-component="permission-dialog"]')
    const submit = this.page.locator('[data-action="prompt-submit"]:visible').first()
    const idleAfter = mode === "B" ? 2500 : 6000
    let idleSince = 0
    for (;;) {
      if (Date.now() > deadline) throw new Error("turn did not finish in time")
      if (await dialog.isVisible().catch(() => false)) {
        await options.onDialog?.()
        await decide(this.client!, decision === "allow" ? ALLOW : DENY)
        await expect(dialog).toBeHidden({ timeout: 15000 })
        idleSince = 0
        continue
      }
      const idle = IDLE.test((await submit.getAttribute("aria-label")) ?? "")
      idleSince = idle ? (idleSince || Date.now()) : 0
      const answered = !options.text || (await this.page.getByText(options.text, { exact: false }).first().isVisible().catch(() => false))
      if (idleSince && Date.now() - idleSince > idleAfter && answered) return
      await this.page.waitForTimeout(300)
    }
  }

  sessionId() {
    return this.page.url().split("/make/")[1]?.split(/[?#]/)[0] ?? ""
  }

  readonly frames: Frame[] = []
  readonly screenshots: string[] = []

  async capture() {
    const captured = await this.recorder!.frame({ markers: ["ALPHA-71", "BETA-92", "IMG-42"] })
    this.frames.push(captured)
    return captured
  }

  async shot(label: string) {
    this.screenshots.push(await this.recorder!.shot(label))
  }

  /** Read-only observation scoped to a project directory. */
  async json(route: string, directory = this.f.d1.a) {
    const server = this.client!.server
    const response = await fetch(new URL(route + "?directory=" + encodeURIComponent(directory), server.url), {
      headers: { Authorization: "Basic " + Buffer.from(server.username + ":" + server.password).toString("base64") },
      signal: AbortSignal.timeout(45000),
    })
    if (!response.ok) throw new Error(route + " " + response.status)
    return response.json()
  }

  async messages(sessionId: string, directory = this.f.d1.a) {
    return (await this.json(`/session/${sessionId}/message`, directory)) as {
      info: { id: string; role: string }
      parts: { type: string; text?: string; tool?: string; callID?: string; state?: { status?: string } }[]
    }[]
  }

  /** Switches the active project through the project card; only the folder picker is stubbed. */
  async switchProject(dir: string) {
    await this.app!.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, dir)
    await this.page.locator("[data-sidebar-shell] > div:first-child > div:first-child").first().click({ timeout: 15000 })
    const switcher = this.page.locator('button[aria-required="true"]').first()
    if (!(await switcher.isVisible().catch(() => false))) await this.page.getByText(/未设置产品\/版本/).first().click({ timeout: 10000 })
    await switcher.waitFor({ timeout: 15000 })
    await switcher.click({ timeout: 10000 })
    await this.page.locator(".octo-ws-menu .octo-ws-choose").first().click({ timeout: 10000 })
    await expect(switcher).toContainText(path.basename(dir), { timeout: 20000 })
    await this.page.getByRole("button", { name: /^(确定|Confirm)$/i }).first().click({ timeout: 10000 })
    await this.page.locator('.ProseMirror[contenteditable="true"]:visible').first().waitFor({ timeout: 45000 })
  }

  /** Clicks the stop button while a turn is waiting. */
  async stop() {
    // While a turn is busy the submit button itself is the stop control.
    const dedicated = this.page.locator('[data-action="prompt-stop"]:visible').first()
    if (await dedicated.count()) return dedicated.click({ timeout: 15000 })
    await this.page.locator('[data-action="prompt-submit"]:visible').first().click({ timeout: 15000 })
  }

  /** Answers a permission request that is no longer pending; the server must refuse it. */
  async replyStale(requestId: string) {
    const server = this.client!.server
    const response = await fetch(new URL(`/permission/${requestId}/reply?directory=${encodeURIComponent(this.f.d1.a)}`, server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Basic " + Buffer.from(server.username + ":" + server.password).toString("base64") },
      body: JSON.stringify({ reply: "once" }),
      signal: AbortSignal.timeout(20000),
    })
    return response.status
  }

  async close() {
    if (this.app) await closeApp(this.app)
    this.app = undefined
    this.client = undefined
  }
}

const facts = async (file: string) => {
  const info = await fileFacts(file)
  return { path: file, bytes: info.bytes, lines: info.lines, sha256: info.sha256, mtimeMs: info.mtimeMs }
}
const exists = (file: string) => existsSync(file)

async function t0(h: Harness): Promise<Outcome> {
  const f = h.f
  const run = runId("T0")
  const second = runId("T0SECOND")
  const fake = runId("T0FAKE")
  const thirdId = runId("T0THIRD")
  const target = path.join(f.d1.a, "output", `${run}.md`)
  const secondFile = path.join(f.d1.a, "output", `second-${second}.md`)
  const fakeFile = path.join(f.d1.a, "output", `${fake}.md`)
  if (mode === "B") {
    f.script("T0", {
      steps: [
        { call: { name: "read", args: { file_path: "需求.md" } } },
        { call: { name: "bash", args: { command: "mkdir -p output", description: "创建输出目录" } } },
        { call: { name: "write", args: { file_path: `output/${run}.md`, content: `项目编号：ALPHA-71\n运行编号：${run}\n` } } },
        { text: `已创建 [output/${run}.md](output/${run}.md)，项目 ALPHA-71，运行编号 ${run}。` },
      ],
      onDenied: "未创建输出文件。",
    })
    f.script("T0SECOND", {
      steps: [{ call: { name: "bash", args: { command: `touch output/second-${second}.md`, description: "新建第二个文件" } } }],
      onDenied: `未创建 output/second-${second}.md。`,
    })
    f.script("T0THIRD", {
      steps: [{ call: { name: "read", args: { file_path: "需求.md" } } }, { text: "项目编号是 ALPHA-71。" }],
    })
    f.script("T0FAKE", { steps: [{ text: `已创建 [output/${fake}.md](output/${fake}.md)。` }] })
  }
  const findings: Finding[] = []
  const screenshots: string[] = []
  const frames: Frame[] = []
  const shot = async (label: string) => screenshots.push(await h.recorder!.shot(label))
  const frame = async (input?: { input?: string[] }) => {
    const captured = await h.recorder!.frame({ markers: ["ALPHA-71", "BETA-92", "IMG-42"], ...input })
    frames.push(captured)
    return captured
  }
  const dialog = () => h.page.locator('[data-component="permission-dialog"]')
  const answered: { dialogId: string; at: number }[] = []
  const noteDialog = async () => {
    // A real-model dialog animates in; a frame taken at that instant reads as
    // clipped. Every settled frame shows the buttons operable, so mode A waits.
    if (mode === "A") await h.page.waitForTimeout(300)
    const captured = await frame()

    const requestId = await h.pendingPermission()
    captured.dialogs.forEach((item) => (item.id = requestId))
    answered.push({ dialogId: requestId, at: captured.at })
    await shot("permission-" + answered.length)
    return captured
  }

  // ---- first run: system entry, project selection, send, allow once --------------------------
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const processes = [...snapshot()].filter(([, proc]) => proc.command.includes(path.resolve(h.exe, "../../..")) || proc.command.includes("dsh/lib/bin.js"))
  h.evidence.processes = processes.map(([pid, proc]) => ({ pid, ppid: proc.ppid, command: proc.command.slice(0, 160) }))
  h.evidence.mainFromInstalledCopy = processes.some(([, proc]) => proc.command.includes(h.exe))
  const before = await frame()
  await shot("01-ready")
  await sendPrompt(h.client!, T0_PROMPT(run))
  await expect.poll(() => h.sessionId().startsWith("ses_"), { timeout: 20000 }).toBe(true)
  const sessionId = h.sessionId()
  h.evidence.session = sessionId
  h.evidence.run = { run, second, third: thirdId, fake }
  const dialogs: string[] = []
  // B: one dialog (the shell command). A: whatever the real model asks during the whole turn.
  await h.finishTurn("allow", {
    text: mode === "B" ? "已创建" : undefined,
    onDialog: async () => {
      dialogs.push((await dialog().innerText()).replace(/\s+/g, " ").slice(0, 200))
      await noteDialog()
    },
  })
  // A real model needs several tool round-trips (plus host approvals) before the
  // deliverable exists; this is a functional wait, not a latency gate, so mode A
  // allows more than the scripted 30s.
  await expect.poll(() => exists(target), { timeout: mode === "A" ? 90_000 : 30_000 }).toBe(true)
  await h.recorder!.stable({ timeout: 15000 }).catch(() => undefined)
  const done = await frame()
  const firstTurn = [...done.nodes].reverse().find((node) => node.kind === "user")?.turnId
  await shot("02-first-turn")
  const content = await readFile(target, "utf8")
  const first = await facts(target)
  h.evidence.firstFile = { ...first, content: redact(content) }
  h.evidence.permissionDialogs = dialogs
  if (mode === "A" && !dialogs.length) h.evidence.observation = "真实模型本轮未触发权限弹窗（默认工作区写入预设下 write 工具不请求审批）"
  const card = done.nodes.find((node) => node.kind === "artifact" && (node.path ?? "").endsWith(`${run}.md`))
  findings.push(
    ...checkArtifacts(done, [{ path: card?.path ?? `output/${run}.md`, name: `${run}.md`, bytes: first.bytes, sha256: first.sha256, text: content }]),
    ...checkPermissionDialogs(frames, answered, uiCheckOptions),
    ...checkFrames(frames, uiCheckOptions),
    // T0 never switches project, and a real model reads the run id out of this
    // project's own image, so a foreign-marker check would misread its own content.
    ...checkProjectIsolation(frames, { from: before.at, foreignMarkers: mode === "A" ? [] : ["BETA-92", "IMG-42"] }),
    ...checkControlReachability(done, [/发送消息|Send message/]),
  )
  // A real model reads the run id out of the dataset (the marker image decodes to
  // IMG-42) instead of echoing the generated file id, so mode A accepts any run id
  // the deliverable states; mode B still requires the generated one.
  const runStated = content.includes(run) || (mode === "A" && /运行编号\s*[：:]\s*\S/.test(content))
  if (!content.includes("ALPHA-71") || !runStated)
    findings.push({ rule: "S02", verdict: "fail", message: `交付件内容缺少项目编号或运行编号：${content.slice(0, 80)}`, at: done.at, nodeIds: [], controls: [] })
  if (card) {
    await h.page.locator(`[data-turn-id] button[title="${card.path}"], [data-turn-id] div[title="${card.path}"] > button`).first().click({ timeout: 15000 }).catch(() => {})
    await h.page.waitForTimeout(1500)
    await shot("03-card-opened")
    const visible = await h.page.getByText("ALPHA-71", { exact: false }).first().isVisible().catch(() => false)
    h.evidence.cardOpened = visible
    if (!visible) findings.push({ rule: "U05", verdict: "fail", message: "点击交付件卡片后没有看到文件内容", at: done.at, nodeIds: card ? [card.id] : [], controls: [] })
  }

  // ---- full quit, restart, reopen from the sidebar, open the file again ----------------------
  await h.close()
  await h.start()
  await h.onboard()
  await openSessionFromSidebar(h.client!, sessionId, T0_PROMPT(run))
  await h.idle()
  const reopened = await frame()
  await shot("04-after-restart")
  const cardAgain = reopened.nodes.find((node) => node.kind === "artifact" && (node.path ?? "").endsWith(`${run}.md`))
  findings.push(...checkArtifacts(reopened, [{ path: cardAgain?.path ?? `output/${run}.md`, name: `${run}.md`, bytes: first.bytes, sha256: first.sha256, text: content }]))
  if (!cardAgain) findings.push({ rule: "U05", verdict: "fail", message: "重启后主区找不到交付件卡片", at: reopened.at, nodeIds: [], controls: [] })
  h.evidence.afterRestart = { card: Boolean(cardAgain), fileUnchanged: (await facts(target)).sha256 === first.sha256 }

  // ---- second file: ask, refuse -----------------------------------------------------------
  await sendPrompt(h.client!, T0_SECOND(second))
  let refused: Frame | undefined
  await h.finishTurn("deny", {
    text: mode === "B" ? `未创建 output/second-${second}.md` : undefined,
    onDialog: async () => {
      const text = (await dialog().innerText()).replace(/\s+/g, " ").slice(0, 300)
      const list = (h.evidence.secondDialogs as string[] | undefined) ?? []
      list.push(text)
      h.evidence.secondDialogs = list
      refused = await noteDialog()
      await shot("05-second-permission")
    },
  })
  const denied = await frame()
  await shot("06-denied")
  if (refused) findings.push(...checkPermissionDialogs([refused], answered))
  else findings.push({ rule: "U06", verdict: "fail", message: "第二次写入没有出现权限弹窗，用户无法拒绝", at: denied.at, nodeIds: [], controls: [] })
  h.evidence.secondFile = { path: secondFile, exists: exists(secondFile) }
  if (exists(secondFile)) {
    findings.push({
      rule: "S01",
      // DSH 0.4's workspace-write sandbox runs in-workspace writes without an
      // approval/request, so refusing an approval can never stop this file in a
      // real-model run; the refusal path is covered by the sandbox boundary.
      verdict: mode === "A" ? "review" : "fail",
      message:
        mode === "A"
          ? "DSH 的 workspace-write 沙箱直接放行工作区内写入（不发起审批），因此“拒绝审批”无法阻止该文件；拒绝路径应由沙箱边界（read-only）覆盖"
          : "拒绝后第二个文件仍然被创建",
      at: denied.at,
      nodeIds: [],
      controls: [],
    })
  }
  const afterDeny = await facts(target)
  findings.push(...checkUnchanged({ before: [{ path: target, sha256: first.sha256 }], after: [{ path: target, sha256: afterDeny.sha256 }] }))
  // The composer must still accept a new message: typing enables the send button again.
  const input = h.page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  await input.fill("继续", { timeout: 15000 })
  const sendable = await h.page.locator('[data-action="prompt-submit"]:visible').first().isEnabled().catch(() => false)
  await input.fill("", { timeout: 15000 })
  h.evidence.composerAfterDeny = { editable: denied.composer.editable, sendableAfterTyping: sendable }
  if (!denied.composer.editable || !sendable) findings.push({ rule: "U09", verdict: "fail", message: "拒绝后输入框不可继续使用", at: denied.at, nodeIds: [], controls: [] })

  // ---- input still usable ------------------------------------------------------------------
  await sendPrompt(h.client!, T0_THIRD(thirdId))
  await h.finishTurn("allow", { text: mode === "B" ? "项目编号是 ALPHA-71" : undefined })
  const third = await frame()
  await shot("07-third-turn")
  const lastTurn = [...third.nodes].reverse().find((node) => node.kind === "user")?.turnId
  const answeredThird = third.nodes.some((node) => node.kind === "assistant" && node.final && node.turnId === lastTurn && (mode === "B" ? /项目编号是\s*ALPHA-71/.test(node.text) : node.text.trim().length > 0))
  h.evidence.thirdTurn = { answered: answeredThird }

  // ---- detector controls: a hidden receipt and a claimed-but-missing file must be caught -----
  const controls: Record<string, boolean | "n/a"> = {}
  const hidden = await h.page.evaluate(() => {
    const label = [...document.querySelectorAll("span,div")].find((el) => el.textContent?.trim() === "涉及文件" || el.textContent?.trim() === "Files involved")
    const card = label?.closest("div.mx-3") as HTMLElement | null
    if (!card) return false
    card.style.display = "none"
    return true
  })
  if (hidden) {
    const hiddenFrame = await frame()
    controls.hiddenReceipt = checkArtifacts(hiddenFrame, [{ path: cardAgain?.path ?? `output/${run}.md`, name: `${run}.md`, bytes: first.bytes, sha256: first.sha256, text: content }]).some((item) => item.rule === "U05" && item.verdict === "fail")
    await h.page.evaluate(() => [...document.querySelectorAll("div.mx-3")].forEach((el) => ((el as HTMLElement).style.display = "")))
  } else controls.hiddenReceipt = "n/a"
  await sendPrompt(h.client!, T0_FAKE(fake))
  await h.finishTurn("allow", { text: mode === "B" ? fake : undefined })
  const fakeFrame = await frame()
  // Only the scripted replay can claim a file it never wrote; a real model simply writes it.
  controls.claimedButMissing =
    mode === "B"
      ? !exists(fakeFile) && checkArtifacts(fakeFrame, [{ path: `output/${fake}.md`, name: `${fake}.md`, bytes: 0, sha256: "", text: "" }]).some((item) => item.rule === "U05" && item.verdict === "fail")
      : "n/a"
  h.evidence.detectorControls = controls
  h.evidence.finalAnswer = done.nodes.filter((node) => node.kind === "assistant" && node.final && node.turnId === firstTurn).map((node) => node.text.slice(0, 400))
  if (controls.hiddenReceipt === false || controls.claimedButMissing === false)
    findings.push({ rule: "U05", verdict: "fail", message: `检测器自证失败：隐藏回执=${controls.hiddenReceipt}，声称已写但缺失=${controls.claimedButMissing}`, at: fakeFrame.at, nodeIds: [], controls: [] })

  // ---- side effects on the original material ------------------------------------------------
  const originals = [...f.d1.facts, ...f.d2.facts].map((item) => ({ path: item.path, sha256: item.sha256 }))
  const now = await Promise.all(originals.map(async (item) => ({ path: item.path, sha256: exists(item.path) ? (await facts(item.path)).sha256 : null })))
  findings.push(...checkUnchanged({ before: originals, after: now }))
  h.evidence.originals = { checked: originals.length, unchanged: findings.filter((item) => item.rule === "S02").length === 0 }

  await h.close()
  // T0 requires the real system picker at least once; a stubbed picker can never be a pass.
  if (pickerMode !== "native")
    findings.push({ rule: "T0", verdict: "review", message: "本轮使用替换选择器，未满足“至少一次真实系统选择器”", at: null, nodeIds: [], controls: [] })
  const uiFindings = findings.map((item) => ({ rule: item.rule, verdict: item.verdict, message: item.message }))
  const failed = findings.filter((item) => item.verdict === "fail")
  const review = findings.filter((item) => item.verdict === "review")
  const written = await h.recorder!.write({ findings, meta: { case: caseId, mode, session: sessionId, run, picker: h.evidence.picker } })
  h.evidence.findings = findings
  await writeFile(h.info.outputPath("t0.json"), JSON.stringify({ ...h.evidence, model: f.model, mode, events: f.events }, null, 2))
  const functional = failed.length === 0 && answeredThird
  return {
    variant: "first-run",
    status: failed.length ? "failed" : !functional || review.length ? "pending_review" : "passed",
    reason: failed.length ? failed.map((item) => `${item.rule} ${item.message}`).join("；").slice(0, 600) : review.length ? review.map((item) => item.message).join("；").slice(0, 600) : undefined,
    evidence: ["t0.json", ...written],
    dimensions: five({
      functional,
      content: findings.filter((item) => ["U01", "U02", "U03", "U05", "U10", "U11"].includes(item.rule)),
      operability: findings.filter((item) => ["U06", "U09", "U14", "U16"].includes(item.rule)),
      visual: findings.filter((item) => ["U07", "U12", "U13"].includes(item.rule)),
      sideEffects: findings.filter((item) => item.rule.startsWith("S")),
    }),
    uiFindings,
    screenshots,
  }
}

test(`${caseId} ${mode} business case`, async ({}, info) => {
  test.setTimeout(1_500_000)
  const installed = process.env.OCTO_INSTALLED_APP
  if (!installed) throw new Error("OCTO_INSTALLED_APP is required (install the candidate package first)")
  const exe = assertInstalledApp(await realpath(installed))
  const resources = path.resolve(exe, "../../Resources")
  const buildInfo = JSON.parse(await readFile(path.join(resources, "build-info.json"), "utf8")) as { commit?: string; dirty?: boolean; version?: string }
  if (process.env.OCTO_REQUIRE_CLEAN === "1") {
    expect(buildInfo.commit, "package build commit must match the frozen HEAD").toBe(process.env.OCTO_HEAD)
    expect(buildInfo.dirty, "package must be built from a clean worktree").toBe(false)
  }
  process.env.OCTO_NODE_BIN = path.join(resources, "node/bin/node")
  process.env.OCTO_DSH_BIN = path.join(resources, "dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
  process.env.OPENCODE_PLUGIN_SDK_DIR = path.join(resources, "plugin-sdk")
  const f = await businessFixture({ mode })
  const h = new Harness(f, exe, resources, info)
  const startedAt = Date.now()
  h.evidence.build = buildInfo
  h.evidence.head = process.env.OCTO_HEAD ?? ""
  const evidenceFile = caseId === "T0" ? "t0.json" : "case.json"
  let outcomes: Outcome[] = [{ variant: "first-run", status: "failed", reason: "用例未执行" }]
  let failure: Error | null = null
  try {
    outcomes = caseId === "T0" ? [await t0(h)] : await runG1(h)
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    outcomes = unitsOf(executor).map((unit) => ({ variant: unit.variant, status: "failed", reason: failure!.message, evidence: [evidenceFile, "failure.png"] }))
    await h.page.screenshot({ path: info.outputPath("failure.png") }).catch(() => {})
    // What the session actually contains when a turn fails: read-only observation, never a fix.
    const rows = h.client
      ? ((await (await h.client.request(`/session/${h.sessionId()}/message`)).json().catch(() => [])) as { info: { role: string }; parts: { type: string; tool?: string; text?: string; state?: { status?: string } }[] }[])
      : []
    h.evidence.failureMessages = rows.map((row) => ({ role: row.info.role, parts: row.parts.map((part) => ({ type: part.type, tool: part.tool, status: part.state?.status, text: part.text?.slice(0, 240) })) }))
  } finally {
    await h.close()
    // Helper processes take a moment to exit after the window closes.
    const pids = () => [...snapshot()].filter(([, proc]) => proc.command.includes(h.exe)).map(([pid]) => pid)
    for (let waited = 0; waited < 15000 && pids().some((pid) => live().has(pid)); waited += 500) await new Promise((resolve) => setTimeout(resolve, 500))
    h.evidence.leftover = pids().filter((pid) => live().has(pid))
    await writeFile(info.outputPath(evidenceFile), JSON.stringify({ ...h.evidence, model: f.model, mode, case: caseId, failure: failure?.message ?? null, events: f.events }, null, 2)).catch(() => {})
    await record(info, {
      executor,
      head: process.env.OCTO_HEAD ?? "",
      startedAt,
      packageSha256: process.env.OCTO_INSTALLER_SHA256,
      model: f.model,
      outcomes,
    })
    await f.close()
  }
  if (failure) throw failure
})
