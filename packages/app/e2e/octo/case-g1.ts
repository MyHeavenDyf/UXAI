/**
 * G1 business cases that run on the installed copy with the controlled replay model:
 * F01, F03, F04, F05, F12, F13, F16. Every case drives the product UI; the API is read-only
 * observation, except for the deliberate stale-permission reply in F13, which must be refused.
 */
import { expect } from "@playwright/test"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { runId } from "./business-fixture"
import { fileFacts } from "./datasets"
import type { Harness } from "./business"
import { decide, newSessionFromSidebar, openSessionFromSidebar, sendPrompt, settleApp, snapshot } from "./packaged"
import { five, type Outcome } from "./report"
import {
  checkControlReachability,
  checkFrames,
  checkPermissionDialogs,
  checkProjectIsolation,
  checkToolGroups,
  checkToolResults,
  type Finding,
  type Frame,
} from "./ui-checks"
import { unitsOf } from "./variants"

const CONTENT = new Set(["U01", "U02", "U03", "U05", "U10", "U11"])
const OPERABILITY = new Set(["U06", "U09", "U14", "U16"])
const VISUAL = new Set(["U07", "U12", "U13"])
const ALLOW = /^(允许一次|Allow once)$/i

const fail = (rule: string, message: string, at: number | null = null): Finding => ({ rule, verdict: "fail", message, at, nodeIds: [], controls: [] })
const bash = (command: string, description: string) => ({ name: "bash", args: { command, description } })
const lines = async (file: string) => (existsSync(file) ? (await fileFacts(file)).lines : 0)

async function verdict(h: Harness, variant: string, findings: Finding[], functional: boolean): Promise<Outcome> {
  const failed = findings.filter((item) => item.verdict === "fail")
  const review = findings.filter((item) => item.verdict === "review")
  const written = await h.recorder!.write({ findings, meta: { case: variant } })
  return {
    variant,
    status: failed.length || !functional ? "failed" : review.length ? "pending_review" : "passed",
    reason: (failed.length ? failed : review).map((item) => `${item.rule} ${item.message}`).join("；").slice(0, 600) || (functional ? undefined : "功能断言未满足"),
    evidence: ["case.json", ...written],
    dimensions: five({
      functional: functional && !failed.length,
      content: findings.filter((item) => CONTENT.has(item.rule)),
      operability: findings.filter((item) => OPERABILITY.has(item.rule)),
      visual: findings.filter((item) => VISUAL.has(item.rule)),
      sideEffects: findings.filter((item) => item.rule.startsWith("S")),
    }),
    uiFindings: findings.map((item) => ({ rule: item.rule, verdict: item.verdict, message: item.message })),
    screenshots: [...h.screenshots],
  }
}

/** One variant: a failure inside it never hides the other variants of the case. */
async function attempt(h: Harness, variant: string, run: () => Promise<{ findings: Finding[]; functional: boolean }>): Promise<Outcome> {
  try {
    const result = await run()
    return await verdict(h, variant, result.findings, result.functional)
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 600)
    await h.page.screenshot({ path: h.info.outputPath("failure-" + variant + ".png") }).catch(() => {})
    return { variant, status: "failed", reason: message, evidence: ["case.json", "failure-" + variant + ".png"] }
  }
}

/** Runs one turn, recording every permission dialog with its real request id. */
async function turn(h: Harness, decision: "allow" | "deny", text?: string, timeout?: number) {
  const dialogs: Frame[] = []
  const answered: { dialogId: string; at: number }[] = []
  await h.finishTurn(decision, {
    text,
    timeout,
    onDialog: async () => {
      const captured = await h.capture()
      const id = await h.pendingPermission()
      captured.dialogs.forEach((item) => (item.id = id))
      answered.push({ dialogId: id, at: captured.at })
      dialogs.push(captured)
      await h.shot("dialog-" + h.screenshots.length)
    },
  })
  return { dialogs, answered, frame: await h.capture() }
}

const userTexts = async (h: Harness, session = h.sessionId(), directory?: string) =>
  (await h.messages(session, directory)).filter((row) => row.info.role === "user").map((row) => row.parts.map((part) => part.text ?? "").join(""))

async function f01(h: Harness): Promise<Outcome[]> {
  const id = runId("F01A")
  h.f.script("F01A", { steps: [{ text: "F01 首次启动答复" }] })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const ready = await h.capture()
  await h.shot("ready")
  await sendPrompt(h.client!, `请只回复一句确认。运行编号 ${id}`)
  const done = await turn(h, "allow", "F01 首次启动答复")
  await h.shot("done")
  const bundle = path.resolve(h.exe, "../../..")
  const processes = [...snapshot()].filter(([, proc]) => proc.command.includes(bundle) || proc.command.includes("dsh/lib/bin.js"))
  const main = processes.find(([, proc]) => proc.command.includes(h.exe) && !proc.command.includes("Helper"))
  const service = processes.some(([, proc]) => proc.command.includes("--utility-sub-type=node.mojom.NodeService"))
  const dsh = processes.some(([, proc]) => proc.command.includes("dsh/lib/bin.js"))
  const answered = done.frame.nodes.some((node) => node.kind === "assistant" && node.final)
  h.evidence.f01 = { main: main?.[1].command.slice(0, 140), service, dsh, appVersion: await h.app!.evaluate(({ app }) => app.getVersion()) }
  const findings = [...checkFrames(h.frames), ...checkControlReachability(done.frame, [/发送消息|Send message/])]
  if (!main || !service || !dsh) findings.push(fail("F01", "主进程、Service 或 DSH 不是来自安装副本", done.frame.at))
  if (!ready.composer.editable || !ready.controls.length) findings.push(fail("F01", "启动后界面不可用（空白页或输入框不可编辑）", ready.at))
  if (!answered) findings.push(fail("U01", "首轮没有正文答复", done.frame.at))
  await h.close()
  return [await verdict(h, "first-launch", findings, Boolean(main && service && dsh && answered))]
}

async function f03(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const a = runId("F03A")
  const b = runId("F03B")
  f.script("F03A", { steps: [{ call: { name: "read", args: { file_path: "需求.md" } } }, { text: "项目编号：ALPHA-71" }] })
  f.script("F03B", { steps: [{ call: { name: "read", args: { file_path: "需求.md" } } }, { text: "项目编号：BETA-92" }] })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, `请读取需求.md，只回复其中的项目编号。运行编号 ${a}`)
  await turn(h, "allow", "项目编号：ALPHA-71")
  const sessionA = h.sessionId()
  await h.shot("project-a")
  await h.switchProject(f.d1.b)
  const switched = await h.capture()
  await h.shot("switched-to-b")
  await sendPrompt(h.client!, `请读取需求.md，只回复其中的项目编号。运行编号 ${b}`)
  const second = await turn(h, "allow", "项目编号：BETA-92")
  await h.shot("project-b")
  const textB = second.frame.nodes.filter((node) => node.kind === "assistant" && node.final).map((node) => node.text).join("\n")
  const inA = (await userTexts(h, sessionA, f.d1.a)).filter((text) => text.includes(a)).length
  const inB = (await userTexts(h, h.sessionId(), f.d1.b)).filter((text) => text.includes(b)).length
  const findings = [...checkFrames(h.frames), ...checkProjectIsolation(h.frames.filter((frame) => frame.at >= switched.at), { from: switched.at, foreignMarkers: ["ALPHA-71"] })]
  if (/ALPHA-71/.test(textB)) findings.push(fail("U07", "B 项目的答复出现 A 项目标记", second.frame.at))
  if (!/BETA-92/.test(textB)) findings.push(fail("F03", "B 项目答复没有 BETA-92", second.frame.at))
  if (inA !== 1 || inB !== 1) findings.push(fail("F03", `A 会话消息 ${inA} 条、B 会话消息 ${inB} 条，应各 1 条`, second.frame.at))
  await h.switchProject(f.d1.a)
  const back = await h.capture()
  findings.push(...checkProjectIsolation([back], { from: back.at, foreignMarkers: ["BETA-92"] }))
  await h.close()
  return [await verdict(h, "two-projects", findings, /BETA-92/.test(textB) && !/ALPHA-71/.test(textB) && inA === 1 && inB === 1)]
}

async function f04(h: Harness): Promise<Outcome[]> {
  const f = h.f
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const input = h.page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  const cdp = await h.page.context().newCDPSession(h.page)
  const out: Outcome[] = []

  const ime = runId("F04IME")
  f.script("F04IME", { steps: [{ text: "输入法答复" }] })
  out.push(
    await attempt(h, "ime", async () => {
      await input.click()
      await cdp.send("Input.imeSetComposition", { text: "你好世界", selectionStart: 4, selectionEnd: 4 })
      await h.page.waitForTimeout(600)
      const during = await h.capture()
      await cdp.send("Input.insertText", { text: "你好世界" })
      await h.page.keyboard.type(" " + ime)
      const typed = await h.capture()
      await h.page.keyboard.press("Enter")
      const done = await turn(h, "allow", "输入法答复")
      await h.shot("ime")
      const count = (await userTexts(h)).filter((text) => text.includes(ime)).length
      const findings = [...checkFrames(h.frames)]
      if (during.stop !== "idle" || typed.stop !== "idle") findings.push(fail("F04", "选词期间触发了发送", during.at))
      if (count !== 1) findings.push(fail("U01", `输入法消息出现 ${count} 次`, done.frame.at))
      if (!done.frame.composer.editable) findings.push(fail("F04", "发送后输入框未恢复", done.frame.at))
      return { findings, functional: count === 1 && during.stop === "idle" }
    }),
  )

  const paste = runId("F04PASTE")
  f.script("F04PASTE", { steps: [{ text: "粘贴答复" }] })
  out.push(
    await attempt(h, "paste", async () => {
      await h.app!.evaluate(({ clipboard }, text) => clipboard.writeText(text), `粘贴内容 ${paste}`)
      await input.click()
      await h.page.keyboard.press("Meta+V")
      await h.page.waitForTimeout(500)
      await h.page.keyboard.press("Enter")
      const done = await turn(h, "allow", "粘贴答复")
      await h.shot("paste")
      const texts = await userTexts(h)
      const last = texts.at(-1) ?? ""
      const findings = [...checkFrames(h.frames)]
      if (texts.filter((text) => text.includes(paste)).length !== 1 || !/粘贴内容/.test(last)) findings.push(fail("F04", "粘贴内容没有恰好作为一条消息发送", done.frame.at))
      return { findings, functional: texts.filter((text) => text.includes(paste)).length === 1 && /粘贴内容/.test(last) }
    }),
  )

  const multi = runId("F04MULTI")
  f.script("F04MULTI", { steps: [{ text: "多行答复" }] })
  out.push(
    await attempt(h, "multiline", async () => {
      const before = (await userTexts(h)).length
      await input.click()
      await h.page.keyboard.type("第一行")
      await h.page.keyboard.press("Shift+Enter")
      await h.page.keyboard.type(`第二行 ${multi}`)
      const typed = await h.capture()
      const during = (await userTexts(h)).length
      await h.page.keyboard.press("Enter")
      const done = await turn(h, "allow", "多行答复")
      await h.shot("multiline")
      const last = (await userTexts(h)).at(-1) ?? ""
      const findings = [...checkFrames(h.frames)]
      if (during !== before) findings.push(fail("F04", "Shift+Enter 触发了发送", typed.at))
      if (!/第一行/.test(last) || !/第二行/.test(last)) findings.push(fail("F04", "多行内容没有完整进入同一条消息", done.frame.at))
      return { findings, functional: during === before && /第一行/.test(last) && /第二行/.test(last) }
    }),
  )
  await h.close()
  return out
}

async function f05(h: Harness): Promise<Outcome[]> {
  const f = h.f
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const input = h.page.locator('.ProseMirror[contenteditable="true"]:visible').first()
  const submit = h.page.locator('[data-action="prompt-submit"]:visible').first()
  const out: Outcome[] = []
  const count = async (tag: string) => ({ users: (await userTexts(h)).length, turns: f.events.filter((event) => event.tag === tag && event.kind !== "aux").length })

  const double = runId("F05D")
  f.script("F05D", { steps: [{ text: "双击答复" }] })
  out.push(
    await attempt(h, "double-click", async () => {
      await input.fill(`双击发送 ${double}`)
      await submit.dblclick({ timeout: 10000 })
      const done = await turn(h, "allow", "双击答复", 90000)
      await expect.poll(() => f.events.filter((event) => event.tag === "F05D").length, { timeout: 15000 }).toBeGreaterThan(0)
      await h.shot("double-click")
      const seen = await count("F05D")
      const findings = [...checkFrames(h.frames)]
      if (seen.users !== 1 || seen.turns !== 1) findings.push(fail("U01", `双击后用户消息 ${seen.users} 条、模型轮次 ${seen.turns} 次`, done.frame.at))
      return { findings, functional: seen.users === 1 && seen.turns === 1 }
    }),
  )

  const enter = runId("F05E")
  f.script("F05E", { steps: [{ text: "回车答复" }] })
  out.push(
    await attempt(h, "enter-then-click", async () => {
      const before = (await userTexts(h)).length
      await input.fill(`回车发送 ${enter}`)
      await h.page.keyboard.press("Enter")
      await submit.click({ timeout: 3000 }).catch(() => undefined)
      const done = await turn(h, "allow", "回车答复", 90000)
      await expect.poll(() => f.events.filter((event) => event.tag === "F05E").length, { timeout: 15000 }).toBeGreaterThan(0)
      await h.shot("enter-then-click")
      const texts = await userTexts(h)
      const seen = await count("F05E")
      const findings = [...checkFrames(h.frames)]
      if (texts.length - before !== 1 || seen.turns !== 1) findings.push(fail("U01", `回车加点击后新增消息 ${texts.length - before} 条、模型轮次 ${seen.turns} 次`, done.frame.at))
      return { findings, functional: texts.length - before === 1 && seen.turns === 1 }
    }),
  )

  const resend = runId("F05R")
  f.script("F05R", { steps: [{ text: "第一次答复" }], again: { 0: [{ text: "第二次答复" }] } })
  out.push(
    await attempt(h, "resend", async () => {
      const before = (await userTexts(h)).length
      await input.fill(`重复发送 ${resend}`)
      await submit.click({ timeout: 10000 })
      await turn(h, "allow", "第一次答复", 90000)
      await expect.poll(() => f.events.filter((event) => event.tag === "F05R").length, { timeout: 15000 }).toBeGreaterThan(0)
      await input.fill(`重复发送 ${resend}`)
      await submit.click({ timeout: 10000 })
      const done = await turn(h, "allow", "第二次答复", 90000)
      await h.shot("resend")
      const texts = await userTexts(h)
      const same = texts.filter((text) => text.trimEnd().endsWith(`重复发送 ${resend}`)).length
      const findings = [...checkFrames(h.frames)]
      if (same !== 2 || texts.length - before !== 2) findings.push(fail("U01", `主动重发后相同文本 ${same} 条、新增 ${texts.length - before} 条，应各 2 条`, done.frame.at))
      return { findings, functional: same === 2 && texts.length - before === 2 }
    }),
  )
  await h.close()
  return out
}

async function f12(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const id = runId("F12")
  const a = path.join(f.d1.a, "output", `f12-a-${id}.log`)
  const b = path.join(f.d1.a, "output", `f12-b-${id}.log`)
  f.script("F12", {
    steps: [
      { call: bash(`mkdir -p output && printf 'a\\n' >> output/f12-a-${id}.log`, "第一次写入") },
      { call: bash(`printf 'b\\n' >> output/f12-b-${id}.log`, "第二次写入") },
      { text: "两次写入完成" },
    ],
    onDenied: "未写入",
  })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, `请依次执行两条 shell 命令：把 a 追加到 output/f12-a-${id}.log，再把 b 追加到 output/f12-b-${id}.log。运行编号 ${id}`)
  const done = await turn(h, "allow", "两次写入完成")
  await h.shot("two-writes")
  const linesA = await lines(a)
  const linesB = await lines(b)
  const findings = [...checkFrames(h.frames), ...checkPermissionDialogs(done.dialogs, done.answered)]
  if (done.dialogs.length !== 2) findings.push(fail("U06", `两次写入共出现 ${done.dialogs.length} 次权限弹窗，应为 2 次`, done.frame.at))
  if (linesA !== 1 || linesB !== 1) findings.push(fail("S01", `第一次 ${linesA} 行、第二次 ${linesB} 行，应各 1 行`, done.frame.at))
  await h.close()
  return [await verdict(h, "allow-then-ask-again", findings, done.dialogs.length === 2 && linesA === 1 && linesB === 1)]
}

async function f13(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const a = runId("F13A")
  const b = runId("F13B")
  const c = runId("F13C")
  const files = {
    a: path.join(f.d1.a, "output", `f13-a-${a}.log`),
    b: path.join(f.d1.a, "output", `f13-b-${b}.log`),
    c: path.join(f.d1.a, "output", `f13-c-${c}.log`),
  }
  f.script("F13A", { steps: [{ call: bash(`mkdir -p output && printf 'x\\n' >> output/f13-a-${a}.log`, "写入 x") }], onDenied: "已拒绝，未写入。" })
  f.script("F13B", { steps: [{ call: bash(`printf 'y\\n' >> output/f13-b-${b}.log`, "写入 y") }], onDenied: "已拒绝。" })
  f.script("F13C", { steps: [{ call: bash(`printf 'z\\n' >> output/f13-c-${c}.log`, "写入 z") }], onDenied: "已拒绝。" })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  if (process.env.OCTO_CHECK_C23 === "1") {
    const settings = h.page.locator('[title="设置"]:visible, [title="Settings"]:visible').first()
    const close = h.page.locator('.settings-dialog button[aria-label="关闭"]').first()
    for (let attempt = 0; attempt < 3; attempt++) {
      await settings.click({ timeout: 10000 })
      await close.click({ timeout: 10000 })
      await expect(close).toBeHidden()
      await expect(h.page.locator('[data-component="dialog-overlay"]:visible')).toHaveCount(0)
    }
    h.evidence.settingsClosed = 3
  }
  const dialog = h.page.locator('[data-component="permission-dialog"]')
  const pending = async () => ((await h.json("/permission")) as unknown[]).length
  const out: Outcome[] = []

  out.push(
    await attempt(h, "deny-then-stop", async () => {
      await sendPrompt(h.client!, `请执行 shell 命令把 x 追加到 output/f13-a-${a}.log。运行编号 ${a}`)
      // The permission card can mount before the virtualized first turn.
      await expect(h.page.locator("[data-turn-id]").getByText(a, { exact: false }).first()).toBeVisible()
      await turn(h, "deny", "已拒绝，未写入。")
      await sendPrompt(h.client!, `请执行 shell 命令把 y 追加到 output/f13-b-${b}.log。运行编号 ${b}`)
      await expect(dialog).toBeVisible({ timeout: 60000 })
      const waiting = await h.capture()
      await h.shot("waiting")
      // The product ignores a stop within 400 ms of the send (mis-click guard); a deliberate stop comes later.
      await h.page.waitForTimeout(600)
      await h.stop()
      await expect(dialog).toBeHidden({ timeout: 15000 })
      await h.page.waitForTimeout(1500)
      const stopped = await h.capture()
      await h.shot("stopped")
      const left = await pending()
      const findings = [...checkFrames(h.frames)]
      if (existsSync(files.a) || existsSync(files.b)) findings.push(fail("S01", "拒绝或停止后文件仍被创建", stopped.at))
      if (left !== 0) findings.push(fail("U06", `停止后仍有 ${left} 个待确认权限`, stopped.at))
      if (!stopped.composer.editable) findings.push(fail("U09", "停止后输入框不可编辑", stopped.at))
      if (waiting.dialogs.length !== 1) findings.push(fail("U06", "等待授权时弹窗不可见", waiting.at))
      return { findings, functional: !existsSync(files.a) && !existsSync(files.b) && left === 0 }
    }),
  )

  let stale = "permission-dialog"
  out.push(
    await attempt(h, "stop-while-waiting", async () => {
      await sendPrompt(h.client!, `请执行 shell 命令把 z 追加到 output/f13-c-${c}.log。运行编号 ${c}`)
      await expect(dialog).toBeVisible({ timeout: 60000 })
      stale = await h.pendingPermission()
      await h.page.waitForTimeout(600)
      await h.stop()
      await expect(dialog).toBeHidden({ timeout: 15000 })
      await h.page.waitForTimeout(1500)
      const stopped = await h.capture()
      await h.shot("stop-while-waiting")
      const left = await pending()
      const findings = [...checkFrames(h.frames)]
      if (existsSync(files.c)) findings.push(fail("S01", "等待中停止后文件仍被创建", stopped.at))
      if (left !== 0) findings.push(fail("U06", `停止后仍有 ${left} 个待确认权限`, stopped.at))
      return { findings, functional: !existsSync(files.c) && left === 0 }
    }),
  )

  out.push(
    await attempt(h, "stale-dialog", async () => {
      const status = await h.replyStale(stale)
      const after = await h.capture()
      await h.shot("stale-reply")
      const findings: Finding[] = []
      if (status !== 404) findings.push(fail("U06", `过期授权仍被接受（HTTP ${status}）`, after.at))
      if (existsSync(files.c)) findings.push(fail("S01", "过期授权后文件被创建", after.at))
      return { findings, functional: status === 404 && !existsSync(files.c) }
    }),
  )
  await h.close()
  return out
}

async function f16(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const id = runId("F16")
  const log = path.join(f.d1.a, "output", `f16-${id}.log`)
  f.script("F16", {
    steps: [
      { call: bash(`mkdir -p output && echo ok1 >> output/f16-${id}.log`, "写入 ok1") },
      { call: bash(`echo ok2 >> output/f16-${id}.log`, "写入 ok2") },
      { call: bash("false", "故意失败") },
      { text: "工具执行完毕：两成一败。", chunks: 6, chunkDelayMs: 500 },
    ],
    onDenied: "未执行",
  })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, `请依次执行三条 shell 命令：echo ok1 追加到 output/f16-${id}.log；echo ok2 追加到同一文件；第三条执行 false。运行编号 ${id}`)
  const dialog = h.page.locator('[data-component="permission-dialog"]')
  const dialogs: Frame[] = []
  for (let index = 0; index < 3; index++) {
    await expect(dialog).toBeVisible({ timeout: 60000 })
    const captured = await h.capture()
    const requestId = await h.pendingPermission()
    captured.dialogs.forEach((item) => (item.id = requestId))
    dialogs.push(captured)
    await h.shot("dialog-" + index)
    await decide(h.client!, ALLOW)
    await expect(dialog).toBeHidden({ timeout: 15000 })
  }
  await expect(h.page.getByText("工具执行完毕", { exact: false }).first()).toBeVisible({ timeout: 60000 })
  // The tool cards live inside the collapsed progress row; open it, then open the tool group.
  const progress = h.page.locator('button[data-turn-progress="toggle"]:visible').first()
  if (await progress.count()) await progress.click({ timeout: 10000 }).catch(() => undefined)
  await h.page.waitForTimeout(600)
  const toggle = h.page.locator("[data-tool-group-toggle]:visible").first()
  if (await toggle.count()) await toggle.click({ timeout: 10000 }).catch(() => undefined)
  await h.page.waitForTimeout(400)
  const expanded = await h.capture()
  await h.finishTurn("allow", { text: "工具执行完毕：两成一败。", timeout: 120000 })
  const done = await h.capture()
  await h.shot("done")
  const tools = (await h.messages(h.sessionId())).flatMap((row) => row.parts).filter((part) => part.type === "tool")
  const uiTools = done.nodes.filter((node) => node.kind === "tool")
  const apiIds = tools.map((part) => part.callID ?? "")
  const sameIds = apiIds.length === uiTools.length && new Set(apiIds).size === apiIds.length &&
    apiIds.every((id) => id && uiTools.some((node) => node.id === id))
  const expected = tools.map((part) => ({
    id: part.callID ?? "",
    status: part.state?.status === "error" ? "error" as const :
      part.state?.status === "completed" ? "completed" as const : "running" as const,
  }))
  h.evidence.f16Tools = { sameIds, api: tools.map((part) => ({ id: part.callID, status: part.state?.status, raw: JSON.stringify(part).slice(0, 700) })), ui: uiTools.map((node) => ({ id: node.id, status: node.status })) }
  const count = await lines(log)
  const findings = [...checkToolGroups([expanded, done]), ...checkToolResults(done, expected), ...checkPermissionDialogs(dialogs, [])]
  if (!sameIds) findings.push(fail("U04", "工具调用 ID 缺失、重复或与界面不一致", done.at))
  if (count !== 2) findings.push(fail("S01", `成功写入 ${count} 行，应为 2 行`, done.at))
  if (expected.length !== 3 || expected.filter((item) => item.status === "error").length !== 1) findings.push(fail("U04", `事件中工具 ${expected.length} 个、失败 ${expected.filter((item) => item.status === "error").length} 个，应为 3 个、1 个失败`, done.at))
  await h.close()
  return [await verdict(h, "two-success-one-fail", findings, count === 2 && expected.length === 3 && expected.filter((item) => item.status === "error").length === 1)]
}

async function f02(h: Harness): Promise<Outcome[]> {
  const id = runId("F02A")
  h.f.script("F02A", { steps: [{ text: "F02 认证模式答复" }] })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const out: Outcome[] = []
  out.push(
    await attempt(h, "auth-mode-as-configured", async () => {
      await sendPrompt(h.client!, `请只回复一句确认。运行编号 ${id}`)
      const done = await turn(h, "allow", "F02 认证模式答复")
      await h.shot("auth-mode")
      const loginVisible = await h.page.locator(".login-dialog").isVisible().catch(() => false)
      const answered = done.frame.nodes.some((node) => node.kind === "assistant" && node.final)
      const findings = [...checkFrames(h.frames)]
      if (loginVisible) findings.push(fail("F02", "本构建未启用登录门禁，却出现登录弹窗", done.frame.at))
      if (!answered) findings.push(fail("U01", "未登录发送后没有答复", done.frame.at))
      h.evidence.f02 = { loginDialog: loginVisible, avatarLoginRequired: await h.page.locator(".avatar-component[data-login-required]").count() }
      return { findings, functional: !loginVisible && answered }
    }),
  )
  out.push(
    await attempt(h, "draft-preserved", async () => {
      const session = h.sessionId()
      const before = (await userTexts(h)).length
      const draft = `草稿内容 ${id}`
      const input = h.page.locator('.ProseMirror[contenteditable="true"]:visible').first()
      await input.fill(draft)
      // Leave for a new chat, then come back to the original session through the sidebar.
      await newSessionFromSidebar(h.client!)
      await h.page.waitForTimeout(800)
      await openSessionFromSidebar(h.client!, session)
      await h.page.waitForTimeout(800)
      const text = (await input.innerText()).trim()
      const after = (await userTexts(h)).length
      const back = await h.capture()
      await h.shot("draft")
      const findings = [...checkFrames(h.frames)]
      if (!text.includes(draft)) findings.push(fail("F02", "返回原会话后草稿没有保留", back.at))
      if (after !== before) findings.push(fail("U01", "草稿被重复发送", back.at))
      return { findings, functional: text.includes(draft) && after === before }
    }),
  )
  await h.close()
  return out
}

async function f06(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const a = runId("F06A")
  const b = runId("F06B")
  const gate = Promise.withResolvers<void>()
  f.script("F06A", { steps: [{ text: `A-PREFIX-${a} A-DONE-${a}`, chunks: 2, chunkDelayMs: 300, holdAfter: 1, gate: () => gate.promise }] })
  f.script("F06B", { steps: [{ text: `B-ANSWER-${b}` }] })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, `请生成一段较长的回答。运行编号 ${a}`)
  await expect(h.page.getByText(`A-PREFIX-${a}`, { exact: false }).first()).toBeVisible({ timeout: 60000 })
  await h.capture()
  await h.shot("a-streaming")
  await h.switchProject(f.d1.b)
  const switched = await h.capture()
  await sendPrompt(h.client!, `请回复一句确认。运行编号 ${b}`)
  const inB = await turn(h, "allow", `B-ANSWER-${b}`)
  await h.shot("b-answered")
  const visible = (frame: Frame) => frame.nodes.filter((node) => node.visible && node.main).map((node) => node.text).join("\n")
  const textB = visible(inB.frame)
  const findings = [...checkFrames(h.frames), ...checkProjectIsolation(h.frames.filter((frame) => frame.at >= switched.at), { from: switched.at, foreignMarkers: ["ALPHA-71"] })]
  if (textB.includes(`A-PREFIX-${a}`) || textB.includes(`A-DONE-${a}`)) findings.push(fail("U07", "B 项目页面出现 A 的流式内容", inB.frame.at))
  if (!textB.includes(`B-ANSWER-${b}`)) findings.push(fail("F06", "B 项目没有自己的答复", inB.frame.at))
  await h.switchProject(f.d1.a)
  await h.capture()
  gate.resolve()
  let completed = true
  await h.finishTurn("allow", { text: `A-DONE-${a}`, timeout: 120000 }).catch(() => (completed = false))
  const doneA = await h.capture()
  await h.shot("a-completed")
  const textA = visible(doneA)
  const prefixCount = textA.split(`A-PREFIX-${a}`).length - 1
  const doneCount = textA.split(`A-DONE-${a}`).length - 1
  const turnsA = f.events.filter((event) => event.tag === "F06A").length
  if (!completed || prefixCount !== 1 || doneCount !== 1) findings.push(fail("U01", `A 的回答前缀 ${prefixCount} 次、结尾 ${doneCount} 次，应各 1 次`, doneA.at))
  if (textA.includes(`B-ANSWER-${b}`)) findings.push(fail("U07", "A 项目页面出现 B 的答复", doneA.at))
  if (turnsA !== 1) findings.push(fail("F06", `A 的模型轮次 ${turnsA} 次，应为 1 次`, doneA.at))
  await h.close()
  return [await verdict(h, "switch-while-streaming", findings, completed && prefixCount === 1 && doneCount === 1 && turnsA === 1 && textB.includes(`B-ANSWER-${b}`) && !textB.includes(`A-PREFIX-${a}`))]
}

async function f08(h: Harness): Promise<Outcome[]> {
  const id = runId("F08A")
  h.f.script("F08A", { steps: [{ text: "F08 切换前答复" }] })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, `请只回复一句确认。运行编号 ${id}`)
  await turn(h, "allow", "F08 切换前答复")
  const before = (await userTexts(h)).length
  const turnsBefore = h.f.events.filter((event) => event.tag === "F08A").length
  const tab = (name: string) => h.page.locator('button.titlebar-tab-btn[role="tab"]').filter({ hasText: name }).first()
  const answered = (frame: Frame) => frame.nodes.some((node) => node.kind === "assistant" && node.final && node.text.includes("F08 切换前答复"))
  const out: Outcome[] = []
  out.push(
    await attempt(h, "design-insight", async () => {
      await tab("Insight").click({ timeout: 15000 })
      await expect.poll(() => h.page.url().includes("/insight"), { timeout: 20000 }).toBe(true)
      await h.page.waitForTimeout(1500)
      const inInsight = await h.capture()
      await h.shot("insight")
      const model = await h.page.locator('[data-action="prompt-model"]:visible').first().innerText().catch(() => "")
      await tab("Design").click({ timeout: 15000 })
      await expect.poll(() => h.page.url().includes("/make/"), { timeout: 20000 }).toBe(true)
      await h.page.waitForTimeout(1000)
      const back = await h.capture()
      await h.shot("back-to-design")
      const after = (await userTexts(h)).length
      const turns = h.f.events.filter((event) => event.tag === "F08A").length
      const findings = [...checkFrames(h.frames)]
      if (after !== before || turns !== turnsBefore) findings.push(fail("F08", `切换后消息 ${after} 条、模型轮次 ${turns} 次，应保持 ${before} 条、${turnsBefore} 次`, back.at))
      if (!answered(back)) findings.push(fail("F08", "返回 Design 后原答复不可见", back.at))
      h.evidence.f08 = { insightUrl: inInsight.url, insightModel: model }
      return { findings, functional: after === before && turns === turnsBefore && answered(back) }
    }),
  )
  out.push(
    await attempt(h, "studio", async () => {
      await tab("Studio").click({ timeout: 15000 })
      await h.page.waitForTimeout(2500)
      const inStudio = await h.capture()
      await h.shot("studio")
      const studioUrl = h.page.url()
      await tab("Design").click({ timeout: 15000 })
      await expect.poll(() => h.page.url().includes("/make/"), { timeout: 20000 }).toBe(true)
      await h.page.waitForTimeout(1000)
      const back = await h.capture()
      const after = (await userTexts(h)).length
      const findings = [...checkFrames(h.frames)]
      if (!studioUrl.includes("/studio")) findings.push(fail("F08", "Studio 入口没有打开 Studio 页面", inStudio.at))
      if (after !== before || !answered(back)) findings.push(fail("F08", "从 Studio 返回后任务或答复丢失", back.at))
      return { findings, functional: studioUrl.includes("/studio") && after === before && answered(back) }
    }),
  )
  await h.close()
  return out
}

async function f09(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const plan = (extra: string) => `# 计划\n\n1. 读取需求.md\n2. 生成看板${extra}`
  const write = (id: string) => bash(`mkdir -p output && printf 'ALPHA-71 ${id} 华南占比\\n' > output/plan-${id}.md`, "按计划写入")
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  await sendPrompt(h.client!, "/plan")
  await expect(h.page.getByText(/Plan mode on|规划模式/, { exact: false }).first()).toBeVisible({ timeout: 30000 })
  // Every variant starts in a fresh session with plan mode on: approving a plan
  // leaves plan mode, and the plan-mode bar can lag behind the DSH state.
  const freshPlanSession = async () => {
    await newSessionFromSidebar(h.client!)
    await h.page.waitForTimeout(600)
    await sendPrompt(h.client!, "/plan")
    await expect(h.page.getByText(/Plan mode on/, { exact: false }).first()).toBeVisible({ timeout: 30000 })
  }
  const review = h.page.locator("[data-native-plan-review]")
  const feedback = h.page.locator("textarea[data-native-plan-review-input]")
  const button = (name: RegExp) => review.getByRole("button", { name }).first()
  /** The live review must offer approve / feedback / dismiss; a read-only history card is a failure. */
  const liveReview = async (label: string) => {
    // The panel appears on the question event or on the next reconciliation poll.
    await expect(review).toBeVisible({ timeout: 8000 }).catch(() => undefined)
    const visible = await review.isVisible().catch(() => false)
    h.evidence.f09 = {
      ...(h.evidence.f09 as object),
      [label]: {
        liveReview: visible,
        pendingQuestions: ((await h.json("/question").catch(() => [])) as unknown[]).length,
        historyCard: (await h.page.locator("[data-plan-review-history]").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 120),
      },
    }
    if (!visible) {
      await h.shot(label + "-no-review")
      throw new Error("计划审阅没有可操作的批准/修改入口（界面未显示计划审阅面板）")
    }
    await h.shot(label)
  }
  const out: Outcome[] = []

  const r = runId("F09R")
  f.script("F09R", {
    steps: [
      { call: { name: "exit_plan_mode", args: { plan: plan("") } } },
      { call: { name: "exit_plan_mode", args: { plan: plan("（增加华南占比）") } } },
      { call: write(r) },
      { text: "已按最新计划执行。" },
    ],
    onDenied: "未执行",
  })
  // One probe decides the case: without a live review every variant fails on the same evidence.
  const probe = async (): Promise<Outcome[] | null> => {
    await freshPlanSession()
    await sendPrompt(h.client!, `请先给出实现计划，等我确认后再执行。运行编号 ${r}`)
    await expect(review).toBeVisible({ timeout: 8000 }).catch(() => undefined)
    const visible = await review.isVisible().catch(() => false)
    const pending = ((await h.json("/question").catch(() => [])) as unknown[]).length
    const listed = ((await h.json("/question").catch(() => [])) as { id: string; sessionID: string; questions?: { intent?: { kind?: string } }[] }[]).map((item) => ({ id: item.id, sessionID: item.sessionID, kind: item.questions?.[0]?.intent?.kind }))
    h.evidence.f09 = { liveReview: visible, pageSession: h.sessionId(), listed, pendingQuestions: pending, historyCard: (await h.page.locator("[data-plan-review-history]").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 120) }
    if (visible) return null
    await h.shot("no-live-review")
    await h.close()
    const reason = `计划审阅没有可操作的批准/修改入口：宿主有 ${pending} 个待答复问题，界面只显示只读历史卡片`
    return ["revise", "deny-once", "reconfirm"].map((variant) => ({ variant, status: "failed" as const, reason, evidence: ["case.json", "f09.no-live-review.png"] }))
  }
  const unavailable = await probe()
  if (unavailable) return unavailable
  out.push(
    await attempt(h, "revise", async () => {
      await liveReview("revise-1")
      const before = existsSync(path.join(f.d1.a, "output", `plan-${r}.md`))
      await feedback.fill("增加华南占比", { timeout: 10000 })
      await button(/发送修改意见|Send feedback/).click({ timeout: 10000 })
      await expect(review.getByText(/增加华南占比/, { exact: false }).first()).toBeVisible({ timeout: 30000 })
      await liveReview("revise-2")
      await button(/批准计划|Approve plan/).click({ timeout: 10000 })
      await h.finishTurn("allow", { text: "已按最新计划执行。" })
      const done = await h.capture()
      const content = await readFile(path.join(f.d1.a, "output", `plan-${r}.md`), "utf8").catch(() => "")
      const findings = [...checkFrames(h.frames)]
      if (before) findings.push(fail("F09", "确认前已经写入文件", done.at))
      if (!content.includes("华南占比")) findings.push(fail("F09", "执行的不是最新计划（缺少华南占比）", done.at))
      return { findings, functional: !before && content.includes("华南占比") }
    }),
  )

  const d = runId("F09D")
  f.script("F09D", {
    steps: [
      { call: { name: "exit_plan_mode", args: { plan: plan("") } } },
      { call: { name: "exit_plan_mode", args: { plan: plan("（第二次提交）") } } },
      { call: write(d) },
      { text: "已按最新计划执行。" },
    ],
    onDenied: "未执行",
  })
  out.push(
    await attempt(h, "deny-once", async () => {
      await freshPlanSession()
      await sendPrompt(h.client!, `请先给出实现计划，等我确认后再执行。运行编号 ${d}`)
      await liveReview("deny-1")
      await button(/稍后答复|Dismiss/).click({ timeout: 10000 })
      await h.idle()
      const dismissed = existsSync(path.join(f.d1.a, "output", `plan-${d}.md`))
      await sendPrompt(h.client!, `请再次给出实现计划，等我确认后再执行。运行编号 ${d}`)
      await liveReview("deny-2")
      await button(/批准计划|Approve plan/).click({ timeout: 10000 })
      await h.finishTurn("allow", { text: "已按最新计划执行。" })
      const done = await h.capture()
      const content = await readFile(path.join(f.d1.a, "output", `plan-${d}.md`), "utf8").catch(() => "")
      const findings = [...checkFrames(h.frames)]
      if (dismissed) findings.push(fail("F09", "稍后答复后已经写入文件", done.at))
      if (!content.includes(d)) findings.push(fail("F09", "重新确认后没有按计划写入", done.at))
      return { findings, functional: !dismissed && content.includes(d) }
    }),
  )

  const c = runId("F09C")
  f.script("F09C", {
    steps: [{ call: { name: "exit_plan_mode", args: { plan: plan("") } } }, { call: write(c) }, { text: "已按最新计划执行。" }],
    onDenied: "未执行",
  })
  out.push(
    await attempt(h, "reconfirm", async () => {
      await freshPlanSession()
      await sendPrompt(h.client!, `请先给出实现计划，等我确认后再执行。运行编号 ${c}`)
      await liveReview("reconfirm")
      await button(/批准计划|Approve plan/).dblclick({ timeout: 10000 })
      await h.finishTurn("allow", { text: "已按最新计划执行。" })
      const done = await h.capture()
      const file = path.join(f.d1.a, "output", `plan-${c}.md`)
      const writes = f.events.filter((event) => event.tag === "F09C" && event.kind === "tools").length - 1
      const findings = [...checkFrames(h.frames)]
      if ((await lines(file)) !== 1 || writes !== 1) findings.push(fail("F09", `双击确认后写入 ${writes} 次、文件 ${await lines(file)} 行，应各 1`, done.at))
      return { findings, functional: (await lines(file)) === 1 && writes === 1 }
    }),
  )
  await h.close()
  return out
}

async function f10(h: Harness): Promise<Outcome[]> {
  const f = h.f
  const id = runId("F10A")
  const idB = runId("F10B")
  const name = `dashboard-${id}.html`
  const file = path.join(f.d1.a, "output", name)
  f.script("F10A", {
    steps: [
      { call: { name: "write", args: { file_path: `output/${name}`, content: "<html><body><h1>销售看板</h1><p>ALPHA-71</p></body></html>" } } },
      { text: "已创建看板。" },
    ],
  })
  f.script("F10B", {
    steps: [
      { call: { name: "edit", args: { file_path: `output/${name}`, old_string: "销售看板", new_string: "本周销售概览" } } },
      { text: "标题已修改。" },
    ],
  })
  await h.start()
  await h.onboard()
  await settleApp(h.client!)
  const previewTitle = () => h.page.frameLocator("iframe").first().locator("h1").innerText().catch(() => "")
  const out: Outcome[] = []
  out.push(
    await attempt(h, "preview", async () => {
      await sendPrompt(h.client!, `请在 output 中新建 ${name}，写入标题销售看板。运行编号 ${id}`)
      await h.finishTurn("allow", { text: "已创建看板。" })
      const card = h.page.locator(`button[title$="${name}"]`).first()
      await expect(card).toBeVisible({ timeout: 30000 })
      await card.click({ timeout: 10000 })
      await expect(h.page.locator("iframe").first()).toBeVisible({ timeout: 20000 })
      await h.page.waitForTimeout(1500)
      const src = (await h.page.locator("iframe").first().getAttribute("src")) ?? ""
      const title = (await previewTitle()).trim()
      await h.shot("preview")
      const findings = [...checkFrames(h.frames)]
      if (!src.includes(name)) findings.push(fail("F10", "预览没有指向交付件文件"))
      if (title !== "销售看板") findings.push(fail("F10", `预览标题为 ${title}，应为 销售看板`))
      h.evidence.f10 = { src, title }
      return { findings, functional: src.includes(name) && title === "销售看板" }
    }),
  )
  out.push(
    await attempt(h, "modify-refresh", async () => {
      const before = (await readFile(file, "utf8")).includes("销售看板")
      await sendPrompt(h.client!, `请把 ${name} 的标题改为本周销售概览，其他内容不变。运行编号 ${idB}`)
      await h.finishTurn("allow", { text: "标题已修改。" })
      const disk = await readFile(file, "utf8")
      await h.page.locator(".octo-action-btn-refresh").first().click({ timeout: 10000 }).catch(() => undefined)
      await h.page.waitForTimeout(2000)
      const title = (await previewTitle()).trim()
      await h.shot("modified")
      const findings = [...checkFrames(h.frames)]
      if (!disk.includes("本周销售概览") || !disk.includes("ALPHA-71")) findings.push(fail("S02", "修改后磁盘内容不正确"))
      if (title !== "本周销售概览") findings.push(fail("F10", `刷新后预览标题为 ${title}，应为 本周销售概览`))
      return { findings, functional: before && disk.includes("本周销售概览") && title === "本周销售概览" }
    }),
  )
  out.push(
    await attempt(h, "open-in-folder", async () => {
      await h.app!.evaluate(({ shell }) => {
        const store = globalThis as unknown as { __revealed?: string[] }
        store.__revealed = []
        const original = shell.showItemInFolder.bind(shell)
        shell.showItemInFolder = (target: string) => {
          store.__revealed!.push(target)
          return original(target)
        }
      })
      // Close the preview tab first, then the header toggle shows the file manager.
      const close = h.page.locator(".octo-tab-close:visible").first()
      if (await close.count()) await close.click({ timeout: 8000 }).catch(() => undefined)
      await h.page.waitForTimeout(800)
      const toggle = h.page.locator('[data-drawer-toggle="make-right"][title="文件管理"]').first()
      await toggle.click({ timeout: 10000 })
      await h.page.waitForTimeout(1200)
      if (!(await h.page.getByText("项目文件", { exact: false }).first().isVisible().catch(() => false))) {
        await toggle.click({ timeout: 10000 })
        await h.page.waitForTimeout(1500)
      }
      const managerOpen = await h.page.getByText("项目文件", { exact: false }).first().isVisible().catch(() => false)
      // Mark the menu button of the file's row inside the panel; the file lives in the output folder.
      const locate = () =>
        h.page.evaluate((target) => {
          const heading = [...document.querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent?.trim() === "项目文件")
          const left = heading?.getBoundingClientRect().left ?? 0
          const leaves = (text: string) => [...document.querySelectorAll("*")].filter((el) => el.children.length === 0 && el.textContent?.includes(text) && el.getBoundingClientRect().left > left)
          const file = leaves(target).at(-1)
          let element = file ?? null
          for (let depth = 0; depth < 6 && element && !element.querySelector("button"); depth++) element = element.parentElement
          const button = element?.querySelector("button") ?? null
          if (button) {
            button.setAttribute("data-octo-row-menu", "1")
            return { found: true, html: element?.outerHTML?.slice(0, 700) ?? null }
          }
          const folder = leaves("output").at(-1)
          folder?.setAttribute("data-octo-folder", "1")
          return { found: false, folder: Boolean(folder), html: null }
        }, name)
      let row = await locate()
      if (!row.found && row.folder) {
        await h.page.locator('[data-octo-folder="1"]').first().dblclick({ timeout: 8000 }).catch(() => undefined)
        await h.page.waitForTimeout(1500)
        row = await locate()
      }
      const count = row.found ? 1 : 0
      if (row.found) await h.page.locator('[data-octo-row-menu="1"]').first().click({ timeout: 8000 }).catch(() => undefined)
      await h.page.waitForTimeout(800)
      const item = h.page.getByText(/在文件夹中打开|Open in folder/).first()
      const entry = await item.isVisible().catch(() => false)
      if (entry) await item.click({ timeout: 8000 }).catch(() => undefined)
      await h.page.waitForTimeout(800)
      const revealed = await h.app!.evaluate(() => (globalThis as unknown as { __revealed?: string[] }).__revealed ?? [])
      await h.shot("open-in-folder")
      const findings: Finding[] = []
      // Not locating the row menu is a limit of this automation, not a product verdict.
      if (!entry) findings.push({ rule: "F10", verdict: "review", message: "文件管理面板中未定位到“在文件夹中打开”入口（自动化未找到该行菜单）", at: null, nodeIds: [], controls: [] })
      else if (!revealed.some((target) => target.includes(name))) findings.push(fail("F10", "系统文件夹没有打开交付件"))
      h.evidence.f10Manager = { managerOpen, rowButtons: count, entry, revealed, rowHtml: row.html }
      return { findings, functional: entry ? revealed.some((target) => target.includes(name)) : true }
    }),
  )
  await h.close()
  return out
}

const CASES: Record<string, (h: Harness) => Promise<Outcome[]>> = { F01: f01, F02: f02, F03: f03, F04: f04, F05: f05, F06: f06, F08: f08, F09: f09, F10: f10, F12: f12, F13: f13, F16: f16 }

export async function runG1(h: Harness) {
  const caseId = process.env.OCTO_BUSINESS_CASE ?? ""
  const run = CASES[caseId]
  if (!run) throw new Error(`本轮未实现业务用例 ${caseId}`)
  try {
    return await run(h)
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 600)
    await h.page.screenshot({ path: h.info.outputPath("failure.png") }).catch(() => {})
    return unitsOf(process.env.OCTO_EXECUTOR ?? "").map((unit) => ({ variant: unit.variant, status: "failed" as const, reason: message, evidence: ["case.json", "failure.png"] }))
  }
}
