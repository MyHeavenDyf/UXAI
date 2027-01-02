/**
 * Live capture for the rules in ./ui-checks: one page.evaluate per frame turns the renderer DOM
 * into a Frame (every DOM read stays inside the browser), and Recorder samples checkpoints,
 * screenshots and a CDP screencast, runs the rules and writes the evidence files.
 */
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { CDPSession, Page, TestInfo } from "@playwright/test"
import { checkFrames, type Finding, type Frame, type Node, type NodeStatus, type Rect } from "./ui-checks"

const DEFAULT_MARKERS = ["ALPHA-71", "BETA-92", "IMG-42"]
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const slug = (label: string) => label.replace(/[^\p{L}\p{N}._-]+/gu, "-")

/** What the browser returns: a frame without the Node-side clock and inputs, plus per-turn facts. */
type Raw = Omit<Frame, "at" | "input" | "turnState"> & { turns: { id: string; error: boolean; stopped: boolean }[] }
type CaptureInput = { at?: number; input?: string[]; markers?: string[]; turnState?: Frame["turnState"] }

/**
 * Runs inside the renderer, so it must stay self-contained (Playwright serialises the source).
 * Missing elements yield empty arrays and neutral values, never exceptions.
 */
function capture(input: { markers: string[] }): Raw {
  const doc = document
  const all = <T extends Element = Element>(selector: string, root: ParentNode | null = doc) => Array.from(root?.querySelectorAll<T>(selector) ?? [])
  const one = (selector: string, root: ParentNode | null = doc) => root?.querySelector(selector) ?? null
  const attr = (el: Element | null | undefined, name: string) => el?.getAttribute(name) ?? null
  const text = (el: Element | null | undefined) => (el instanceof HTMLElement ? el.innerText : (el?.textContent ?? "")).trim()
  const flat = (el: Element | null | undefined) => text(el).replace(/\s+/g, " ")
  /** innerText glues inline spans together ("x2" + "2 成功"), so rows are read child by child. */
  const spaced = (el: Element | null) => all(":scope > *", el).map(text).filter(Boolean).join(" ")

  const opacityOf = (el: Element | null) => {
    let value = 1
    for (let node: Element | null = el; node && value > 0; node = node.parentElement) {
      const opacity = Number(getComputedStyle(node).opacity)
      value *= Number.isFinite(opacity) ? opacity : 1
    }
    return value
  }
  const rendered = (el: Element | null | undefined): el is Element => !!el && el.getClientRects().length > 0
  const visible = (el: Element | null | undefined) => {
    if (!rendered(el)) return false
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden" && opacityOf(el) > 0
  }
  const clipped = (el: Element, box: DOMRect) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (!/hidden|clip/.test(style.overflowX + style.overflowY)) continue
      const outer = parent.getBoundingClientRect()
      if (outer.left > box.left + 0.5 || outer.top > box.top + 0.5 || outer.right < box.right - 0.5 || outer.bottom < box.bottom - 0.5) return true
    }
    return false
  }

  const route = /#\/(?:make|insight)\/([^/?#]+)/.exec(location.hash)
  const sessionId = route?.[1] ? decodeURIComponent(route[1]) : null
  const mainColumn = one(".make-chat-content") ?? all(".scroll-view__viewport").find((el) => one("[data-turn-id]", el)) ?? null
  const turnRoots = all("[data-turn-id]").filter((el) => !el.parentElement?.closest("[data-turn-id]"))
  const lastTurn = attr(turnRoots.at(-1), "data-turn-id")
  const turnOf = (el: Element) => {
    let id: string | null = null
    for (let node: Element | null = el; node; node = node.parentElement) id = attr(node, "data-turn-id") ?? id
    return id
  }
  /** True inside a group, sub-task or progress row whose toggle is closed. */
  const collapsed = (el: Element) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const toggle = one(":scope > button[aria-expanded='false']", parent)
      if (toggle && toggle !== el && !toggle.contains(el)) return true
    }
    return false
  }

  const TOOL_STATUS: Record<string, NodeStatus> = { 运行中: "running", 完成: "completed", 已取消: "stopped", 已中断: "stopped", 结果未确认: "unknown", 错误: "error" }
  const SUBTASK_STATUS: Record<string, NodeStatus> = { 运行中: "running", 完成: "completed", 部分完成: "unknown", 状态未知: "unknown", 已中断: "stopped", 已中止: "stopped", 错误: "error", 存在异常: "error" }
  const PROGRESS_STATUS: Record<string, NodeStatus> = {
    等待确认: "pending", 等待授权: "pending", 正在继续生成: "running", 存在异常: "error", 部分完成: "unknown", 状态未知: "unknown",
    已中断: "stopped", 已中止: "stopped", 运行中: "running", 思考中: "running", 生成中: "running", 执行工具中: "running", 深度思考中: "running",
  }
  const badge = (el: Element | null, table: Record<string, NodeStatus>) => {
    for (const span of all("span.inline-flex.rounded", el)) {
      const status = table[flat(span)]
      if (status) return status
    }
    return null
  }
  const groupStatus = (el: Element | null) => {
    const summary = all("span.inline-flex.rounded", el).map(flat).find((value) => /运行中|成功|失败|已中断|已取消|结果未确认/.test(value)) ?? ""
    if (/运行中/.test(summary)) return "running"
    if (/失败/.test(summary)) return "error"
    if (/已中断|已取消/.test(summary)) return "stopped"
    if (/结果未确认/.test(summary)) return "unknown"
    return /成功/.test(summary) ? "completed" : null
  }

  const nodes: Node[] = []
  const opacities: number[] = []
  const used = new Set<string>()
  const uniq = (base: string) => {
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}:${n}`
    used.add(id)
    return id
  }
  const push = (el: Element, kind: Node["kind"], fields: Partial<Node> & { id: string }) => {
    const main = !!mainColumn?.contains(el)
    if (main) opacities.push(opacityOf(el))
    nodes.push({
      kind,
      turnId: turnOf(el),
      sessionId,
      text: text(el),
      visible: visible(el),
      main,
      collapsed: collapsed(el),
      group: attr(el.closest("[data-subtask-key]"), "data-subtask-key"),
      title: null,
      status: null,
      path: null,
      version: null,
      open: false,
      final: false,
      order: nodes.length,
      ...fields,
    })
  }

  // One selector keeps the nodes in document order; the chain below decides the kind.
  const NODE_SELECTOR = [
    ".octo-revert-zone > div.flex.flex-col.items-end",
    '[data-component="user-message"]',
    ".octo-make-turn > div.px-4:not(.mx-3):not([role]) > *",
    '[data-component="text-part"]',
    "[data-tool-call-id]",
    "[data-tool-group-key]",
    "[data-subtask-key]",
    "[data-plan-review-history]",
    "[data-turn-id] > div[title] > button",
    "div.mx-3 > div.flex.flex-col > button[title]",
    "button.octo-preview-entry",
    '[data-turn-id] [role="alert"]',
    '[data-turn-id] .error-card',
    '[data-turn-id] [data-slot="session-recovery-notice"]',
    '[data-turn-id] [data-slot="session-turn-retry"]',
    '[data-turn-id] [data-slot="session-turn-continuing"]',
    '[data-slot="session-turn-thinking"]',
    ".octo-spinner",
    "[data-turn-id] > div.mx-3.mb-3.p-3",
    '[data-component="reasoning-part"]',
    '[data-component="tool-part-wrapper"]',
    ".octo-make-turn > div.mx-3",
  ].join(", ")
  for (const el of all(NODE_SELECTOR)) {
    const turn = el.closest("[data-turn-id]")
    const scope = attr(turn, "data-turn-id") ?? "turn"
    const index = (selector: string) => all(selector, turn).indexOf(el)
    if (el.matches(".octo-revert-zone > div.flex.flex-col.items-end")) {
      push(el, "user", { id: uniq(`turn:${scope}:user`), text: text(one(":scope > div.break-words", el)) || text(el) })
    } else if (el.matches('[data-component="user-message"]')) {
      push(el, "user", { id: uniq(`turn:${scope}:user`), text: text(one('[data-slot="user-message-text"]', el)) || text(el) })
    } else if (el.matches(".octo-make-turn > div.px-4:not(.mx-3):not([role]) > *")) {
      push(el, "assistant", { id: uniq(`turn:${scope}:prose:${[...(el.parentElement?.children ?? [])].indexOf(el)}`) })
    } else if (el.matches('[data-component="text-part"]')) {
      push(el, "assistant", { id: uniq(`turn:${scope}:prose:${index('[data-component="text-part"]')}`), text: text(one('[data-slot="text-part-body"]', el)) || text(el) })
    } else if (el.matches("[data-tool-call-id]")) {
      const group = attr(el.closest("[data-tool-group-key]"), "data-tool-group-key")
      push(el, "tool", { id: attr(el, "data-runtime-call-id") ?? attr(el, "data-tool-call-id") ?? "", title: attr(el, "title") ?? flat(el.firstElementChild), status: badge(el, TOOL_STATUS), group })
    } else if (el.matches("[data-tool-group-key]")) {
      const toggle = one("[data-tool-group-toggle]", el)
      push(el, "tool-group", { id: attr(el, "data-tool-group-key") ?? "", title: flat(one("span", toggle)), status: groupStatus(toggle), open: attr(toggle, "aria-expanded") === "true", text: spaced(toggle) })
    } else if (el.matches("[data-subtask-key]")) {
      const key = attr(el, "data-subtask-key") ?? ""
      const header = one(":scope > button[aria-expanded]", el)
      push(el, "subtask", { id: `subtask:${key}`, group: key, title: attr(one("span[title]", header), "title"), status: badge(header, SUBTASK_STATUS), open: attr(header, "aria-expanded") === "true" })
    } else if (el.matches("[data-plan-review-history]")) {
      push(el, "plan", { id: uniq(`turn:${scope}:plan-review`), title: flat(one("button > span", el)), open: attr(one("button", el), "aria-expanded") === "true" })
    } else if (el.matches("[data-turn-id] > div[title] > button, div.mx-3 > div.flex.flex-col > button[title], button.octo-preview-entry")) {
      const entry = el.matches("button.octo-preview-entry")
      const label = flat(one(entry ? ".octo-preview-entry__title" : "span", el))
      const target = entry ? attr(one(".octo-preview-entry__title", el), "title") : attr(el.matches("div[title] > button") ? el.parentElement : el, "title")
      const status = el.matches(".octo-preview-entry--failed") ? "error" : el.matches(".octo-preview-entry--pending") ? "pending" : null
      push(el, "artifact", { id: uniq(`artifact:${target ?? label}`), path: target && /[\\/]/.test(target) ? target : null, title: label || null, status })
    } else if (el.matches('[data-turn-id] [role="alert"], [data-turn-id] .error-card')) {
      push(el, "error", { id: uniq(`turn:${scope}:error`), title: flat(one(".font-medium", el)) || null, status: "error" })
    } else if (el.matches('[data-turn-id] [data-slot="session-recovery-notice"]')) {
      push(el, "error", { id: uniq(`turn:${scope}:recovery`), status: "error" })
    } else if (el.matches('[data-turn-id] [data-slot="session-turn-retry"]')) {
      push(el, "placeholder", { id: uniq(`turn:${scope}:retry`), status: "running" })
    } else if (el.matches('[data-turn-id] [data-slot="session-turn-continuing"]')) {
      push(el, "placeholder", { id: uniq(`turn:${scope}:continuing`), status: "running" })
    } else if (el.matches('[data-slot="session-turn-thinking"]')) {
      push(el, "placeholder", { id: uniq(`turn:${scope}:thinking`), status: "running" })
    } else if (el.matches(".octo-spinner")) {
      push(el, "placeholder", { id: uniq("spinner") })
    } else if (el.matches("[data-turn-id] > div.mx-3.mb-3.p-3")) {
      push(el, "placeholder", { id: uniq(`turn:${scope}:generating`), status: "running" })
    } else if (el.matches('[data-component="reasoning-part"]')) {
      const streaming = el.hasAttribute("data-streaming")
      const title = flat(one('[data-slot="reasoning-part-title"]', el)) || (streaming ? "思考中" : null)
      const open = streaming || !!one('[data-slot="reasoning-part-chevron"][data-open]', el)
      push(el, "reasoning", { id: uniq(`turn:${scope}:reasoning:${index('[data-component="reasoning-part"]')}`), title, text: text(one('[data-component="markdown"]', el)), open })
    } else if (el.matches('[data-component="tool-part-wrapper"]')) {
      const failed = one('[data-kind="tool-error-card"], [role="alert"]', el)
      const active = one('[data-component="text-shimmer"][data-active="true"]', el)
      push(el, "tool", { id: uniq(`turn:${scope}:tool:${index('[data-component="tool-part-wrapper"]')}`), title: flat(one('[data-slot="basic-tool-tool-title"]', el)) || null, status: failed ? "error" : active ? "running" : "completed" })
    } else if (el.matches(".octo-make-turn > div.mx-3:has([data-turn-progress])")) {
      push(el, "tool-group", { id: uniq(`turn:${scope}:progress`), status: badge(el, PROGRESS_STATUS), open: attr(one("[data-turn-progress='toggle']", el), "aria-expanded") === "true", text: spaced(one("[data-turn-progress]", el)) })
    } else if (el.matches(".octo-make-turn > div.mx-3")) {
      // Reasoning: inline while generating (left border), otherwise a button with an optional body.
      const first = el.firstElementChild
      const inline = !!first?.matches("div") && parseFloat(getComputedStyle(el).borderLeftWidth) > 0
      const folded = !!first?.matches("div") && !!one(":scope > button", first)
      if (inline || folded) {
        const body = inline ? el.lastElementChild : first?.lastElementChild
        const title = inline ? flat(first) : flat(one(":scope > button > span", first))
        push(el, "reasoning", { id: uniq(`turn:${scope}:reasoning`), title, text: el.children.length > 1 || (first?.children.length ?? 0) > 1 ? text(body) : "", open: inline || (first?.children.length ?? 0) > 1 })
      } else if (first?.matches("div.px-3.py-2") && /…$/.test(flat(el))) {
        push(el, "placeholder", { id: uniq(`turn:${scope}:waiting`), status: "running" })
      }
    }
  }
  const finals = new Map<string, Node>()
  for (const node of nodes) if (node.kind === "assistant" && node.group === null && node.turnId !== null) finals.set(node.turnId, node)
  for (const node of finals.values()) node.final = true

  const CONTROL = "button, [role='button'], a[href], input, textarea, select, [role='tab']"
  const DIALOG = "[data-component='permission-dialog'], .octo-perm-dock, [data-native-plan-review], .octo-question-dock"
  const dialogId = (el: Element) =>
    attr(el, "data-dialog-id") ??
    attr(el, "data-permission-id") ??
    attr(el, "data-request-id") ??
    attr(el, "data-question-id") ??
    (el.matches("[data-native-plan-review]") ? "native-plan-review" : el.matches(".octo-question-dock") ? "octo-question-dock" : el.matches(".octo-perm-dock") ? "octo-perm-dock" : "permission-dialog")
  const controlName = (el: Element) => attr(el, "aria-label") || attr(el, "title") || flat(el).slice(0, 40)
  const dialogs = all(DIALOG).map((el): Frame["dialogs"][number] => ({
    id: dialogId(el),
    kind: el.matches("[data-native-plan-review]") ? "plan" : el.matches(".octo-question-dock") ? "confirm" : "permission",
    turnId: turnOf(el) ?? lastTurn,
    sessionId,
    text: text(el),
    controls: all(CONTROL, el).filter(rendered).map(controlName),
    stale: el.matches("[data-stale], [data-expired], [aria-disabled='true']") || !!one("[data-stale], [data-expired]", el),
  }))
  for (const dialog of dialogs)
    nodes.push({
      id: uniq(`dialog:${dialog.id}`),
      kind: dialog.kind === "plan" ? "plan" : "permission",
      turnId: dialog.turnId,
      sessionId,
      text: dialog.text,
      visible: true,
      main: false,
      collapsed: false,
      group: dialog.id,
      title: null,
      status: "pending",
      path: null,
      version: null,
      open: true,
      final: false,
      order: nodes.length,
    })

  const containerOf = (el: Element) => {
    const dialog = el.closest(DIALOG)
    if (dialog) return dialogId(dialog)
    const subtask = attr(el.closest("[data-subtask-key]"), "data-subtask-key")
    if (subtask) return subtask
    const group = attr(el.closest("[data-tool-group-key]"), "data-tool-group-key")
    if (group) return group
    if (el.closest("[data-sidebar-shell]")) return "sidebar"
    if (el.closest("header[data-tauri-drag-region], .titlebar-tab-btn")) return "titlebar"
    if (el.closest(".make-composer, .pm-editor-wrapper, .ins-pm-editor-wrapper, .prompt-approval-toolbar, [data-action='prompt-submit'], [data-action='prompt-model'], [data-action='prompt-stop']")) return "composer"
    return mainColumn?.contains(el) ? "main" : "panel"
  }
  const controls = all(CONTROL).filter(rendered).map((el): Frame["controls"][number] => {
    const box = el.getBoundingClientRect()
    const tag = el.tagName.toLowerCase()
    const tabindex = attr(el, "tabindex")
    const hit = doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    const native = ["button", "input", "textarea", "select"].includes(tag) || (tag === "a" && el.hasAttribute("href"))
    return {
      name: controlName(el),
      role: attr(el, "role") ?? tag,
      container: containerOf(el),
      visible: visible(el),
      enabled: !el.hasAttribute("disabled") && attr(el, "aria-disabled") !== "true",
      inViewport: box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight,
      hit: !!hit && (hit === el || el.contains(hit)),
      clipped: clipped(el, box),
      focusable: !el.closest("[inert]") && (native || (tabindex !== null && Number(tabindex) >= 0)),
      rect: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
    }
  })

  const editor = all(".ProseMirror[contenteditable]").find(visible) ?? null
  const submit = all("[data-action='prompt-submit']").find(visible) ?? all(".prompt-approval-toolbar button").filter(visible).at(-1) ?? null
  const model = all("[data-action='prompt-model']").find(visible) ?? null
  // The project card is the clickable first block of the sidebar; without it the first block is the new-chat row.
  const card = one("[data-sidebar-shell] > div:first-child > div:first-child")
  const project = card && getComputedStyle(card).cursor === "pointer" ? (text(card).split("\n").map((line) => line.trim()).find(Boolean) ?? null) : null
  const submitLabel = attr(submit, "aria-label") ?? attr(submit, "title") ?? ""
  const generating = !!one('[data-slot="session-turn-thinking"]') || all("[data-turn-id] > div.mx-3.mb-3.p-3").some(visible)
  const busy =
    /停止生成|正在发送消息|排队发送|Stop generating|Sending message|Queue message/.test(submitLabel) ||
    rendered(one("[data-action='prompt-stop']")) ||
    (!one("[data-action='prompt-submit']") && generating)
  const stoppedDivider = (root: Element | null) => all('[data-slot="compaction-part-label"]', root).some((el) => /^(已停止|已中断|Stopped|Interrupted)$/.test(flat(el)))
  const turns = turnRoots.map((root) => {
    const id = attr(root, "data-turn-id") ?? ""
    return { id, error: nodes.some((node) => node.kind === "error" && node.turnId === id && node.visible), stopped: stoppedDivider(root) }
  })
  const last = turns.at(-1)

  const dots = all('[data-slot="model-status-dot"]').filter(visible)
  const dot = dots.find((el) => /^(true|)$/.test(attr(el, "data-in-use") ?? "")) ?? dots.find((el) => el.closest("[data-action='prompt-model']")) ?? dots[0]
  const availability = attr(dot, "data-availability")
  const probe = attr(dot, "data-probe-only")
  const light = availability === "available" ? "ok" : availability === "busy" ? "slow" : availability === "unavailable" ? "down" : "unknown"
  const viewport = mainColumn?.closest(".scroll-view__viewport") ?? all(".scroll-view__viewport").find((el) => one("[data-turn-id]", el)) ?? null
  const top = viewport?.scrollTop ?? 0
  const height = viewport?.scrollHeight ?? 0
  const client = viewport?.clientHeight ?? 0

  return {
    url: location.href,
    project,
    sessionId,
    model: model ? flat(model) : null,
    draft: text(editor),
    composer: { editable: attr(editor, "contenteditable") === "true", sendEnabled: !!submit && !submit.hasAttribute("disabled") && attr(submit, "aria-disabled") !== "true" },
    stop: busy ? "running" : last?.stopped ? "stopped" : last?.error ? "failed" : "idle",
    scroll: { top, height, client, userScrolledUp: top + client < height - 24 },
    nodes,
    controls,
    dialogs,
    markers: input.markers.filter((marker) => doc.body.innerText.includes(marker)),
    rendering: {
      blurred: !!mainColumn && [mainColumn, ...all("*", mainColumn)].some((el) => /blur/.test(getComputedStyle(el).filter + getComputedStyle(el).getPropertyValue("backdrop-filter"))),
      opacity: opacities.length ? Math.min(...opacities) : 1,
      overflowX: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
      brokenImages: all<HTMLImageElement>("img").filter((img) => img.complete && img.naturalWidth === 0).length,
    },
    status: dot ? { light, explanation: attr(dot, "title") || attr(dot, "aria-label") || "", source: probe !== null && probe !== "false" ? "probe" : "request" } : { light: "unknown", explanation: "", source: "none" },
    turns,
  }
}

const deriveTurnState = (turns: Raw["turns"], stop: Frame["stop"]): Frame["turnState"] => {
  const last = turns.at(-1)?.id
  return Object.fromEntries(turns.map((turn) => [turn.id, stop === "running" && turn.id === last ? "running" : turn.error ? "error" : turn.stopped ? "stopped" : "completed"]))
}

/** One frame of the live renderer. `at` is a Node-side monotonic clock in ms; `input` lists user actions since the previous frame. */
export async function captureFrame(page: Page, input: CaptureInput = {}): Promise<Frame> {
  const { turns, ...frame } = await page.evaluate(capture, { markers: input.markers ?? DEFAULT_MARKERS })
  return { ...frame, at: input.at ?? Math.round(performance.now()), input: input.input ?? [], turnState: input.turnState ?? deriveTurnState(turns, frame.stop) }
}

const layoutOf = (frame: Frame | undefined) =>
  frame ? JSON.stringify([frame.nodes.map((node) => [node.id, node.text, node.visible]), frame.controls.map((control) => [control.name, control.role, control.rect])]) : null

export class Recorder {
  readonly frames: Frame[] = []
  private readonly checkpoints: { label: string; at: number }[] = []
  private readonly ready: Promise<void>
  private queue: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly page: Page,
    private readonly info: TestInfo,
    private readonly name: string,
  ) {
    this.ready = mkdir(info.outputPath(), { recursive: true }).then(() => undefined)
    this.ready.catch(() => undefined)
  }

  /** Capture one frame now and append it; captures are serialised so `frames` keeps capture order. */
  frame(input: Omit<CaptureInput, "at"> = {}): Promise<Frame> {
    const run = this.queue.then(() => captureFrame(this.page, input))
    this.queue = run.catch(() => undefined)
    return run.then((frame) => (this.frames.push(frame), frame))
  }

  /** Poll captures until the predicate holds; every sample is appended and listed as a checkpoint. */
  async until(label: string, predicate: (frame: Frame) => boolean, options: { timeout?: number; interval?: number } = {}): Promise<Frame> {
    const timeout = options.timeout ?? 30_000
    const deadline = performance.now() + timeout
    for (;;) {
      const frame = await this.frame()
      this.checkpoints.push({ label, at: frame.at })
      if (predicate(frame)) return frame
      if (performance.now() >= deadline) throw new Error(`until("${label}") timed out after ${timeout}ms`)
      await sleep(options.interval ?? 250)
    }
  }

  /** Background sampling for the streaming and flicker rules; safe to start and stop repeatedly. */
  start(intervalMs = 500): void {
    this.stop()
    let busy = false
    this.timer = setInterval(() => {
      if (busy) return
      busy = true
      void this.frame().catch(() => undefined).finally(() => (busy = false))
    }, intervalMs)
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  /** Full-page screenshot into the test output dir; returns the file name. */
  async shot(label: string): Promise<string> {
    const file = `${this.name}.${slug(label)}.png`
    await this.ready
    await this.page.screenshot({ path: path.join(this.info.outputPath(), file), fullPage: true })
    return file
  }

  /** Clipped screenshot of a viewport rect (a control or node rect from a frame); returns the file name. */
  async region(label: string, rect: Rect): Promise<string> {
    const file = `${this.name}.${slug(label)}.png`
    await this.ready
    await this.page.screenshot({ path: path.join(this.info.outputPath(), file), clip: rect })
    return file
  }

  /** CDP screencast frames (JPEG) into <name>.screencast/ with index.json of {file, at}; stop() resolves with the directory. */
  screencast(): { stop: () => Promise<string> } {
    const dir = path.join(this.info.outputPath(), `${this.name}.screencast`)
    const index: { file: string; at: number }[] = []
    const writes: Promise<unknown>[] = []
    let session: CDPSession | undefined
    const started = (async () => {
      await this.ready
      await mkdir(dir, { recursive: true })
      const cdp = await this.page.context().newCDPSession(this.page)
      session = cdp
      cdp.on("Page.screencastFrame", (event) => {
        const file = `${String(index.length).padStart(5, "0")}.jpg`
        index.push({ file, at: Math.round(performance.now()) })
        writes.push(writeFile(path.join(dir, file), Buffer.from(event.data, "base64")))
        void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined)
      })
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 })
    })().catch((error: unknown) => console.warn("[ui-capture] screencast unavailable:", error))
    return {
      stop: async () => {
        await started
        if (session) {
          await session.send("Page.stopScreencast").catch(() => undefined)
          await session.detach().catch(() => undefined)
        }
        await Promise.all(writes)
        await writeFile(path.join(dir, "index.json"), JSON.stringify(index))
        return dir
      },
    }
  }

  /** Two consecutive identical layout samples (same node ids, texts and control rects). */
  async stable(options: { timeout?: number; interval?: number } = {}): Promise<Frame> {
    const timeout = options.timeout ?? 10_000
    const deadline = performance.now() + timeout
    let previous = layoutOf(this.frames.at(-1))
    for (;;) {
      const frame = await this.frame()
      const current = layoutOf(frame)
      if (previous === current) return frame
      previous = current
      if (performance.now() >= deadline) throw new Error(`layout did not stabilise within ${timeout}ms`)
      await sleep(options.interval ?? 250)
    }
  }

  /** Runs checkFrames(frames) plus any extra findings. */
  findings(extra: Finding[] = []): Finding[] {
    return [...checkFrames(this.frames), ...extra]
  }

  /** Writes <name>.frames.json (Frame[]) and <name>.findings.json ({ meta, findings }); returns their file names. */
  async write(extra: { findings?: Finding[]; meta?: Record<string, unknown> } = {}): Promise<string[]> {
    const dir = this.info.outputPath()
    const files = [`${this.name}.frames.json`, `${this.name}.findings.json`]
    const meta = { name: this.name, frames: this.frames.length, checkpoints: this.checkpoints, ...extra.meta }
    await this.ready
    await Promise.all([
      writeFile(path.join(dir, files[0]!), JSON.stringify(this.frames)),
      writeFile(path.join(dir, files[1]!), JSON.stringify({ meta, findings: this.findings(extra.findings) }, null, 2)),
    ])
    return files
  }
}
