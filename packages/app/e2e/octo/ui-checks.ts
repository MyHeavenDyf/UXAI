/**
 * UI anomaly rules U01–U16 of the task book (§9.2) plus the side-effect rules that decide
 * "实际副作用". Every rule is a pure function over captured frames, so the detectors can be
 * verified against planted positives and negatives (§9.4) without a running application.
 *
 * A rule never infers a pass from another rule: it either produces findings with evidence
 * (node ids, control names, frame time) or nothing.
 */

export type Rect = { x: number; y: number; width: number; height: number }
export type NodeKind =
  | "user"
  | "assistant"
  | "reasoning"
  | "tool"
  | "tool-group"
  | "subtask"
  | "artifact"
  | "error"
  | "plan"
  | "permission"
  | "placeholder"
export type NodeStatus = "running" | "completed" | "error" | "pending" | "stopped" | "unknown"
export type TurnState = "running" | "completed" | "error" | "stopped" | "unknown"

/** One rendered block of the conversation. `main` is false for anything outside the main column. */
export type Node = {
  id: string
  kind: NodeKind
  turnId: string | null
  sessionId: string | null
  text: string
  visible: boolean
  main: boolean
  collapsed: boolean
  /** Tool-group id, sub-task id or reasoning phase this block belongs to. */
  group: string | null
  title: string | null
  status: NodeStatus | null
  path: string | null
  version: string | null
  /** Tool groups: detail is open. Assistant blocks: this is the turn's final answer. */
  open: boolean
  final: boolean
  order: number
}

export type Control = {
  name: string
  role: string
  container: string
  visible: boolean
  enabled: boolean
  inViewport: boolean
  /** elementFromPoint at the control's centre resolves to the control or one of its descendants. */
  hit: boolean
  clipped: boolean
  focusable: boolean
  rect: Rect | null
}

export type Dialog = {
  id: string
  kind: "permission" | "plan" | "confirm" | "other"
  turnId: string | null
  sessionId: string | null
  text: string
  controls: string[]
  /** Bound to a turn or session that is no longer current. */
  stale: boolean
}

export type Frame = {
  at: number
  url: string
  project: string | null
  sessionId: string | null
  model: string | null
  draft: string
  composer: { editable: boolean; sendEnabled: boolean }
  stop: "idle" | "running" | "stopping" | "stopped" | "failed" | "unknown"
  turnState: Record<string, TurnState>
  scroll: { top: number; height: number; client: number; userScrolledUp: boolean }
  nodes: Node[]
  controls: Control[]
  dialogs: Dialog[]
  /** User actions since the previous frame, e.g. "toggle:tool-group-1"; an expected collapse is not a defect. */
  input: string[]
  /** Project markers and other identifiers visible anywhere in the window. */
  markers: string[]
  rendering: { blurred: boolean; opacity: number; overflowX: boolean; brokenImages: number }
  status: { light: "ok" | "slow" | "down" | "unknown"; explanation: string; source: "probe" | "request" | "none" }
}

export type Verdict = "fail" | "review"
export type Finding = { rule: string; verdict: Verdict; message: string; at: number | null; nodeIds: string[]; controls: string[] }

const finding = (rule: string, verdict: Verdict, message: string, at: number | null = null, nodeIds: string[] = [], controls: string[] = []): Finding => ({
  rule,
  verdict,
  message,
  at,
  nodeIds,
  controls,
})

/** Rendered in the main column, not inside a collapsed detail. */
const shown = (node: Node) => node.visible && node.main && !node.collapsed
const norm = (text: string) => text.replace(/\s+/g, " ").trim()
const ids = (nodes: Node[]) => nodes.map((node) => node.id)
const ofTurn = (frame: Frame, turnId: string) => frame.nodes.filter((node) => node.turnId === turnId)
const turns = (frame: Frame) => Object.keys(frame.turnState)

/** Worst verdict per rule; a rule without findings passes. */
export function verdicts(findings: Finding[]) {
  const out: Record<string, Verdict | "pass"> = {}
  for (const item of findings) {
    const current = out[item.rule]
    if (current === "fail" || (current === "review" && item.verdict === "review")) continue
    out[item.rule] = item.verdict
  }
  return out
}

// U01 · one user echo and one main position for the final answer of every turn
export function checkSingleEcho(frames: Frame[]): Finding[] {
  return frames.flatMap((frame) =>
    turns(frame).flatMap((turnId) => {
      const own = ofTurn(frame, turnId)
      const users = own.filter((node) => node.kind === "user" && shown(node))
      const answers = own.filter((node) => node.kind === "assistant" && node.final && shown(node))
      return [
        ...(users.length > 1 ? [finding("U01", "fail", `同一 turn 的用户消息在主区出现 ${users.length} 次`, frame.at, ids(users))] : []),
        ...(answers.length > 1
          ? [finding("U01", "fail", `同一 turn 的最终回答在主区有 ${answers.length} 个展示位置`, frame.at, ids(answers))]
          : []),
      ]
    }),
  )
}

const RECEIPT = /子\s*Agent\s*执行成功|子任务执行成功|sub-?agent\s+(succeeded|completed|finished)/i

// U02 · a sub-task receipt is not a final answer: no duplicate dispatch, no empty or duplicated conclusion
export function checkSubtaskReceipts(frames: Frame[], options?: UiCheckOptions): Finding[] {
  return frames.flatMap((frame) =>
    turns(frame).flatMap((turnId) => {
      const own = ofTurn(frame, turnId)
      const receipts = own.filter((node) => node.kind === "subtask" && shown(node) && RECEIPT.test(node.text))
      const groups = receipts.map((node) => node.group ?? node.id)
      const duplicated = [...new Set(groups.filter((group, index) => groups.indexOf(group) !== index))]
      const answers = own.filter((node) => node.kind === "assistant" && node.final && shown(node) && norm(node.text))
      const texts = answers.map((node) => norm(node.text))
      const identical = [...new Set(texts.filter((text, index) => texts.indexOf(text) !== index))]
      const errors = own.filter((node) => node.kind === "error" && shown(node))
      // A slash-command turn answers with a command receipt, not with prose, and
      // a turn the user ended by declining a plan review or a permission has
      // nothing to answer: the card already carries the outcome.
      const command = own.some((node) => node.kind === "user" && node.text.trim().startsWith("/"))
      const declined = own.some((node) => shown(node) && /未批准|已拒绝|declined|dismissed/i.test(node.text))
      const dispatched = own.some((node) => node.kind === "subtask" && shown(node))
      const empty =
        !command &&
        !declined &&
        !(options?.subagentDispatchIsNotEmpty && dispatched) &&
        frame.turnState[turnId] === "completed" &&
        !answers.length &&
        !errors.length
      return [
        ...duplicated.map((group) =>
          finding("U02", "fail", `子任务 ${group} 的派发回执在主区重复出现`, frame.at, ids(receipts.filter((node) => (node.group ?? node.id) === group))),
        ),
        ...identical.map((text) =>
          finding("U02", "fail", `主区出现重复结论：${text.slice(0, 40)}`, frame.at, ids(answers.filter((node) => norm(node.text) === text))),
        ),
        ...(empty
          ? [
              finding(
                "U02",
                "fail",
                receipts.length ? "主区只有派发回执，没有最终答复" : "turn 已完成但主区没有正文答复",
                frame.at,
                ids(receipts),
              ),
            ]
          : []),
      ]
    }),
  )
}

// U03 · one reasoning title and one copy of its content per phase; different sub-tasks stay independent
export function checkReasoningDuplicates(frames: Frame[]): Finding[] {
  return frames.flatMap((frame) =>
    turns(frame).flatMap((turnId) => {
      const reasoning = ofTurn(frame, turnId).filter((node) => node.kind === "reasoning" && shown(node))
      const phases = [...new Set(reasoning.map((node) => node.group ?? turnId))]
      return phases.flatMap((phase) => {
        const own = reasoning.filter((node) => (node.group ?? turnId) === phase)
        const titles = own.map((node) => norm(node.title ?? ""))
        const bodies = own.map((node) => norm(node.text))
        return [
          ...[...new Set(titles.filter((title, index) => title && titles.indexOf(title) !== index))].map((title) =>
            finding("U03", "fail", `同一阶段重复展示思考标题：${title.slice(0, 40)}`, frame.at, ids(own.filter((node) => norm(node.title ?? "") === title))),
          ),
          ...[...new Set(bodies.filter((body, index) => body && bodies.indexOf(body) !== index))].map((body) =>
            finding("U03", "fail", `同一阶段重复展示同一份思考内容：${body.slice(0, 40)}`, frame.at, ids(own.filter((node) => norm(node.text) === body))),
          ),
        ]
      })
    }),
  )
}

const PARTIAL = /部分失败|失败\s*\d|\d+\s*成功\s*·\s*\d+\s*失败|\d\s*项失败|partial\s+failure|\d+\s+failed/i

// U04 · every tool result is individually visible, a mixed group says so, and an open group stays open
export function checkToolGroups(frames: Frame[]): Finding[] {
  const opened = new Map<string, string | null>()
  return frames.flatMap((frame) =>
    frame.nodes
      .filter((node) => node.kind === "tool-group")
      .flatMap((group) => {
        const tools = frame.nodes.filter((node) => node.kind === "tool" && node.group === group.id)
        const failed = tools.filter((node) => node.status === "error")
        const unlabelled = tools.filter((node) => !node.status)
        const seen = new Set<string>()
        const duplicated = tools.filter((node) => (seen.has(node.id) ? true : (seen.add(node.id), false)))
        const hiddenFailure = failed.filter((node) => !node.visible)
        const turn = group.turnId
        const wasOpen = opened.has(group.id)
        const closedByUser = frame.input.includes("toggle:" + group.id)
        // A group that was open while its turn was running must stay open unless the user closed it.
        const autoClosed = wasOpen && !group.open && !closedByUser && turn !== null && frame.turnState[turn] === "running"
        if (group.open) opened.set(group.id, turn)
        else opened.delete(group.id)
        return [
          ...(failed.length && !PARTIAL.test(group.text)
            ? [finding("U04", "fail", `工具组有 ${failed.length} 项失败，但组摘要未标明部分失败`, frame.at, [group.id, ...ids(failed)])]
            : []),
          ...unlabelled.map((node) => finding("U04", "fail", "工具结果没有状态", frame.at, [node.id])),
          ...duplicated.map((node) => finding("U04", "fail", "同一工具结果重复出现", frame.at, [node.id])),
          ...hiddenFailure.map((node) => finding("U04", "fail", "失败的工具结果不可见，无法定位", frame.at, [node.id, group.id])),
          ...(autoClosed ? [finding("U04", "fail", "展开的工具组在流式更新中被自动收回", frame.at, [group.id])] : []),
        ]
      }),
  )
}

/** U04 · the rendered tool results match the read-only event ledger one by one. */
export function checkToolResults(frame: Frame, expected: { id: string; status: NodeStatus }[]): Finding[] {
  const tools = frame.nodes.filter((node) => node.kind === "tool")
  return [
    ...expected.flatMap((item) => {
      const node = tools.find((candidate) => candidate.id === item.id)
      if (!node) return [finding("U04", "fail", `事件中的工具调用 ${item.id} 在界面上没有结果`, frame.at)]
      return node.status === item.status
        ? []
        : [finding("U04", "fail", `工具 ${item.id} 在界面上显示为 ${node.status ?? "无状态"}，事件为 ${item.status}`, frame.at, [node.id])]
    }),
    ...tools
      .filter((node) => !expected.some((item) => item.id === node.id))
      .map((node) => finding("U04", "fail", `界面出现事件中没有的工具结果 ${node.id}`, frame.at, [node.id])),
  ]
}

export type ExpectedArtifact = { path: string; name: string; version?: string; bytes: number; sha256: string; text?: string }

// U05 · the final deliverable is discoverable in the main area, matches the disk, and no old card poses as the new draft
export function checkArtifacts(frame: Frame, expected: ExpectedArtifact[]): Finding[] {
  const cards = frame.nodes.filter((node) => node.kind === "artifact" && shown(node))
  return [
    ...expected.flatMap((artifact) => {
      const matches = cards.filter((node) => node.path === artifact.path)
      const wrongVersion = matches.filter((node) => artifact.version && node.version && node.version !== artifact.version)
      return [
        ...(matches.length === 0
          ? [finding("U05", "fail", `主区找不到交付件卡片：${artifact.name}`, frame.at, [], [])]
          : matches.length > 1
            ? [finding("U05", "fail", `交付件卡片重复：${artifact.name}`, frame.at, ids(matches))]
            : []),
        ...wrongVersion.map((node) =>
          finding("U05", "fail", `交付件 ${artifact.name} 的版本为 ${node.version}，磁盘版本为 ${artifact.version}`, frame.at, [node.id]),
        ),
        ...(artifact.bytes === 0 ? [finding("U05", "fail", `交付件 ${artifact.name} 在磁盘上为空`, frame.at, ids(matches))] : []),
        ...(artifact.text !== undefined && !norm(artifact.text)
          ? [finding("U05", "fail", `交付件 ${artifact.name} 打开后没有内容`, frame.at, ids(matches))]
          : []),
      ]
    }),
    ...cards
      .filter((node) => node.path && !expected.some((artifact) => artifact.path === node.path))
      .map((node) => finding("U05", "fail", `主区出现不在本次交付清单中的卡片：${node.path ?? node.title ?? node.id}`, frame.at, [node.id])),
  ]
}

const ACTION = /写入|修改|删除|执行|运行|读取|创建|write|edit|delete|run|execute|read|create/i
const SCOPE = /允许一次|始终允许|总是允许|allow\s+once|always\s+allow/i
const DENY = /拒绝|deny|reject/i

// U06 · a permission dialog names object, action and scope; its buttons are reachable, hit-testable and act once
export function checkPermissionDialogs(
  frames: Frame[],
  answered: { dialogId: string; at: number }[] = [],
  options?: UiCheckOptions,
): Finding[] {
  const seen = new Set<string>()
  const judged = options?.firstDialogOccurrenceOnly
    ? frames.filter((frame) =>
        frame.dialogs.some((dialog) => {
          if (dialog.kind !== "permission" || seen.has(dialog.id)) return false
          seen.add(dialog.id)
          return true
        }),
      )
    : frames
  return judged.flatMap((frame) =>
    frame.dialogs
      .filter((dialog) => dialog.kind === "permission")
      .flatMap((dialog) => {
        const buttons = frame.controls.filter((control) => control.container === dialog.id || dialog.controls.includes(control.name))
        const blocked = buttons.filter((control) => !control.visible || !control.inViewport || !control.hit || control.clipped)
        const actionable = buttons.filter((control) => control.enabled && control.hit && control.visible)
        const again = answered.some((item) => item.dialogId === dialog.id && item.at < frame.at)
        return [
          ...(ACTION.test(dialog.text) ? [] : [finding("U06", "fail", "权限弹窗没有标明动作", frame.at, [], buttons.map((b) => b.name))]),
          ...(dialog.text.trim().length > 0 ? [] : [finding("U06", "fail", "权限弹窗没有标明对象", frame.at)]),
          ...(buttons.some((control) => SCOPE.test(control.name)) ? [] : [finding("U06", "fail", "权限弹窗没有标明授权范围", frame.at, [], buttons.map((b) => b.name))]),
          ...(buttons.some((control) => DENY.test(control.name)) ? [] : [finding("U06", "fail", "权限弹窗没有拒绝入口", frame.at, [], buttons.map((b) => b.name))]),
          ...blocked.map((control) =>
            finding(
              "U06",
              options?.transientOperabilityIsReview && control.visible ? "review" : "fail",
              `审批按钮不可操作：${control.name}（${[
                control.visible ? "" : "不可见",
                control.inViewport ? "" : "不在可滚达区域",
                control.hit ? "" : "被遮挡",
                control.clipped ? "被裁切" : "",
              ]
                .filter(Boolean)
                .join("、")}）`,
              frame.at,
              [],
              [control.name],
            ),
          ),
          ...(dialog.stale && actionable.length
            ? [finding("U06", "fail", "过期授权弹窗仍可操作，可能作用于新任务", frame.at, [], actionable.map((control) => control.name))]
            : []),
          ...(again ? [finding("U06", "fail", "已答复的授权弹窗再次出现", frame.at)] : []),
        ]
      }),
  )
}

// U07 · after a project/model switch nothing of the previous project flashes and everything belongs to the current session
export function checkProjectIsolation(frames: Frame[], input: { from: number; project?: string; foreignMarkers: string[]; model?: string }): Finding[] {
  return frames
    .filter((frame) => frame.at >= input.from)
    .flatMap((frame) => [
      ...frame.markers
        .filter((marker) => input.foreignMarkers.includes(marker))
        .map((marker) => finding("U07", "fail", `切换到 ${input.project} 后仍显示其他项目标记 ${marker}`, frame.at)),
      ...(!input.project || frame.project === input.project ? [] : [finding("U07", "fail", `当前项目显示为 ${frame.project ?? "空"}，应为 ${input.project}`, frame.at)]),
      ...(input.model && frame.model && frame.model !== input.model
        ? [finding("U07", "fail", `当前模型显示为 ${frame.model}，应为 ${input.model}`, frame.at)]
        : []),
      ...frame.nodes
        .filter((node) => node.visible && node.sessionId && frame.sessionId && node.sessionId !== frame.sessionId)
        .map((node) => finding("U07", "fail", `会话 ${frame.sessionId} 中显示属于 ${node.sessionId} 的内容`, frame.at, [node.id])),
    ])
}

export type ErrorKind = "rate-limit" | "quota" | "auth" | "stream" | "busy"
const ERROR_TEXT: Record<ErrorKind, { must: RegExp; forbid: RegExp; label: string }> = {
  "rate-limit": { must: /429|频率|限流|rate\s*limit|too\s+many\s+requests/i, forbid: /登录|过期|重新登录|sign\s*in|log\s*in|unauthorized|401/i, label: "限流" },
  quota: { must: /配额|额度|quota|exhaust/i, forbid: /登录|过期|重新登录|sign\s*in|log\s*in|unauthorized|401/i, label: "配额为零" },
  auth: { must: /401|403|认证|授权|unauthorized|forbidden|api\s*key/i, forbid: /频率|限流|rate\s*limit/i, label: "认证失败" },
  stream: { must: /中断|断开|连接|网络|流|interrupted|disconnected|network|stream|connection/i, forbid: /参数|缺参|missing.*(param|argument)|invalid.*(param|argument)|工具.*参数/i, label: "断流" },
  busy: { must: /繁忙|忙碌|503|busy|overload|unavailable/i, forbid: /登录|过期|重新登录|sign\s*in|log\s*in/i, label: "服务繁忙" },
}
const RECOVER = /重试|继续|恢复|retry|continue|resume/i

// U08 · the real cause is shown, existing text survives, a continuation neither repeats nor skips, and a recovery action exists
export function checkErrorPresentation(
  frame: Frame,
  input: { kind: ErrorKind; before?: string; after?: string; paragraphs?: string[] },
): Finding[] {
  const errors = frame.nodes.filter((node) => node.kind === "error" && shown(node))
  const text = errors.map((node) => node.text).join("\n")
  const rule = ERROR_TEXT[input.kind]
  const answers = frame.nodes.filter((node) => node.kind === "assistant" && shown(node)).map((node) => norm(node.text))
  const joined = answers.join("\n")
  const recovery = frame.controls.filter((control) => RECOVER.test(control.name) && control.visible && control.hit && control.enabled)
  const missingParagraphs = (input.paragraphs ?? []).filter((paragraph) => !joined.includes(norm(paragraph)))
  const before = input.before ? norm(input.before) : null
  const after = input.after ? norm(input.after) : null
  return [
    ...(errors.length ? [] : [finding("U08", "fail", `没有显示${rule.label}错误`, frame.at)]),
    ...(errors.length && !rule.must.test(text) ? [finding("U08", "fail", `错误提示没有说明真实原因（${rule.label}）`, frame.at, ids(errors))] : []),
    ...(rule.forbid.test(text) ? [finding("U08", "fail", `${rule.label}被误报为其他原因：${text.slice(0, 80)}`, frame.at, ids(errors))] : []),
    ...(before && !joined.includes(before) ? [finding("U08", "fail", "断流前的已有正文没有保留", frame.at, ids(errors))] : []),
    ...(after && answers.filter((answer) => answer.includes(after)).length !== 1
      ? [finding("U08", "fail", `续写内容出现 ${answers.filter((answer) => answer.includes(after)).length} 次`, frame.at, ids(errors))]
      : []),
    ...(before && after && !joined.includes(before + " " + after) && !joined.includes(before + after)
      ? [finding("U08", "fail", "续写没有接在已有正文之后", frame.at, ids(errors))]
      : []),
    ...(missingParagraphs.length ? [finding("U08", "fail", `断流后缺段：${missingParagraphs.join(" / ").slice(0, 80)}`, frame.at, ids(errors))] : []),
    ...(recovery.length ? [] : [finding("U08", "fail", "没有可执行的恢复动作", frame.at)]),
  ]
}

// U09 · the stop state on screen is the real one: no fake stop, no revival, no endless spinner, sending stays possible
export function checkStopState(frames: Frame[], input: { turnId: string; expected: "stopped" | "stopping" | "failed" | "unknown" | "running" }): Finding[] {
  const last = frames.at(-1)
  if (!last) return [finding("U09", "fail", "没有可判定的画面")]
  const own = ofTurn(last, input.turnId)
  const running = own.filter((node) => node.status === "running" || node.kind === "placeholder")
  const restarts = frames.slice(1).filter((frame) => frame.turnState[input.turnId] === "running" && frames[0]!.turnState[input.turnId] !== "running")
  return [
    ...(last.stop === input.expected ? [] : [finding("U09", "fail", `界面停止状态为 ${last.stop}，实际为 ${input.expected}`, last.at)]),
    ...(input.expected === "stopped" && running.length ? [finding("U09", "fail", "显示已停止但仍有运行中的内容", last.at, ids(running))] : []),
    ...(input.expected === "running" && last.stop !== "running" ? [finding("U09", "fail", "任务仍在执行但界面显示已停止", last.at)] : []),
    ...(input.expected !== "running" && last.stop !== "running" && (!last.composer.editable || !last.composer.sendEnabled)
      ? [finding("U09", "fail", "停止后输入框不可继续发送", last.at)]
      : []),
    ...restarts.map((frame) => finding("U09", "fail", "已停止的任务在后续画面中重新运行", frame.at)),
  ]
}

// U10 · region facts: 150 / 90 / 240 / 62.5% belong to the right region, with the right unit and source
export type SalesBenchmark = { total: number; byRegion: Record<string, number>; share: Record<string, number> }
type Extracted = { amounts: Record<string, number[]>; shares: Record<string, number[]>; totals: number[] }

const NUMBER_SOURCE = "(\\d+(?:\\.\\d+)?)\\s*(%|万元|万|千元|元)?"
const SHARE_HINT = /占比|比例|占|share|percent/i
const TOTAL_HINT = /总额|合计|总计|总共|total|sum/i
const UNIT_SCALE: Record<string, number> = { "": 1, "%": 1, 元: 1, 万: 10000, 万元: 10000, 千元: 1000 }

/**
 * Reads what the text says about each region. A region owns the numbers up to the next region
 * name; a number right after a total keyword that does not itself follow a region is a grand
 * total, and a number after 占比/比例 or with a % unit is a share. Units are normalised to 元.
 */
export function extractSalesFacts(text: string, regions: string[]): Extracted {
  const flat = text.replace(/[*_`#>|]/g, " ").replace(/\s+/g, " ")
  const amounts: Record<string, number[]> = Object.fromEntries(regions.map((region) => [region, []]))
  const shares: Record<string, number[]> = Object.fromEntries(regions.map((region) => [region, []]))
  const totals: number[] = []
  for (const region of regions) {
    for (const hit of flat.matchAll(new RegExp(region, "g"))) {
      const rest = flat.slice(hit.index + region.length)
      const next = regions.map((other) => rest.indexOf(other)).filter((index) => index >= 0)
      const window = rest.slice(0, Math.min(48, ...next))
      let cursor = 0
      let seenNumber = false
      for (const match of window.matchAll(new RegExp(NUMBER_SOURCE, "g"))) {
        const between = window.slice(cursor, match.index)
        const unit = match[2] ?? ""
        const value = Number(match[1]) * (UNIT_SCALE[unit] ?? 1)
        if (unit === "%" || SHARE_HINT.test(between)) shares[region]!.push(Number(match[1]))
        // "华南合计 150" is the region's own subtotal; "华南 150，占总额 240" hands 240 to the totals.
        else if (TOTAL_HINT.test(between) && seenNumber) continue
        else amounts[region]!.push(value)
        cursor = match.index + match[0].length
        seenNumber = true
      }
    }
  }
  for (const hit of flat.matchAll(new RegExp(TOTAL_HINT.source, "gi"))) {
    const before = flat.slice(Math.max(0, hit.index - 6), hit.index)
    if (regions.some((region) => before.includes(region))) continue
    const after = flat.slice(hit.index + hit[0].length, hit.index + hit[0].length + 24)
    const match = new RegExp(NUMBER_SOURCE).exec(after)
    // A total is the number the keyword introduces: "总额：240", not a column header followed by a row.
    const between = match ? after.slice(0, match.index) : ""
    if (!match || match[2] === "%" || between.length > 10 || /\d/.test(between) || regions.some((region) => between.includes(region))) continue
    totals.push(Number(match[1]) * (UNIT_SCALE[match[2] ?? ""] ?? 1))
  }
  return { amounts, shares, totals }
}

/**
 * `strict` is for controlled replay, where the wording is known. Real model output may phrase
 * facts differently, so a fact that cannot be located is a review item, never a silent pass;
 * a value attributed to the wrong region always fails.
 */
export function checkSalesFacts(
  text: string,
  benchmark: SalesBenchmark,
  options: { sources?: string[]; strict?: boolean; shares?: string[] } = {},
): Finding[] {
  const { sources = [], strict = true, shares: requiredShares = Object.keys(benchmark.share) } = options
  const regions = Object.keys(benchmark.byRegion)
  const facts = extractSalesFacts(text, regions)
  const regionTotals = Object.values(benchmark.byRegion)
  const regionShares = Object.values(benchmark.share)
  const flat = text.replace(/\s+/g, " ")
  const missing = (message: string) => finding("U10", strict ? "fail" : "review", message)
  return [
    ...regions.flatMap((region) => {
      const amounts = facts.amounts[region] ?? []
      const shares = facts.shares[region] ?? []
      const others = regionTotals.filter((value) => value !== benchmark.byRegion[region])
      const otherShares = regionShares.filter((value) => value !== benchmark.share[region])
      return [
        ...(amounts.includes(benchmark.byRegion[region]!) ? [] : [missing(`正文没有给出 ${region} 的合计 ${benchmark.byRegion[region]}`)]),
        ...amounts
          .filter((value) => others.includes(value))
          .map((value) => finding("U10", "fail", `${region} 被写成 ${value}，该数值属于其他区域`)),
        ...(!requiredShares.includes(region) || shares.includes(benchmark.share[region]!)
          ? []
          : [missing(`正文没有给出 ${region} 占比 ${benchmark.share[region]}%`)]),
        ...shares
          .filter((value) => otherShares.includes(value))
          .map((value) => finding("U10", "fail", `${region} 占比被写成 ${value}%，该数值属于其他区域`)),
      ]
    }),
    ...(facts.totals.includes(benchmark.total) ? [] : [missing(`正文没有给出总额 ${benchmark.total}`)]),
    ...facts.totals
      .filter((value) => regionTotals.includes(value))
      .map((value) => finding("U10", "fail", `总额被写成 ${value}，该数值属于单个区域`)),
    ...sources.filter((source) => !flat.includes(source)).map((source) => missing(`正文没有注明来源文件 ${source}`)),
  ]
}

const PROTOCOL = /data:\s*\[DONE\]|chat\.completion\.chunk|"tool_calls"|"function_call"|<think>|<\/think>|```tool_call/i

// U11 · long tables, code, Chinese paths and images render intact and nothing of the wire protocol leaks
export function checkContentIntegrity(frame: Frame, copied?: string): Finding[] {
  const texts = frame.nodes.filter((node) => shown(node) && node.kind === "assistant")
  const visible = texts.map((node) => norm(node.text)).join("\n")
  return [
    ...(frame.rendering.brokenImages > 0 ? [finding("U11", "fail", `有 ${frame.rendering.brokenImages} 张图片加载失败`, frame.at)] : []),
    ...texts
      .filter((node) => ((node.text.match(/```/g) ?? []).length & 1) === 1)
      .map((node) => finding("U11", "fail", "代码块没有闭合", frame.at, [node.id])),
    ...texts.filter((node) => PROTOCOL.test(node.text)).map((node) => finding("U11", "fail", "正文泄漏原始协议内容", frame.at, [node.id])),
    ...(frame.rendering.overflowX ? [finding("U11", "fail", "页面出现意外横向溢出", frame.at)] : []),
    ...(copied !== undefined && norm(copied) !== visible ? [finding("U11", "fail", "复制结果与可见内容不一致", frame.at)] : []),
  ]
}

// U12 · history traversal: merge ids along the scroll trajectory and compare with the ordered benchmark
export function checkHistoryTraversal(
  frames: Frame[],
  expected: { orderedIds: string[]; first: string; middle: string; last: string },
): Finding[] {
  const merged: string[] = []
  const findings: Finding[] = []
  for (const frame of frames) {
    const rows = frame.nodes.filter((node) => (node.kind === "user" || node.kind === "assistant") && node.visible).sort((a, b) => a.order - b.order)
    const frameIds = ids(rows)
    const duplicated = frameIds.filter((id, index) => frameIds.indexOf(id) !== index)
    if (duplicated.length) findings.push(finding("U12", "fail", `同一画面中消息重复：${[...new Set(duplicated)].slice(0, 5).join(", ")}`, frame.at))
    if (frame.scroll.height > frame.scroll.client && !rows.length)
      findings.push(finding("U12", "fail", "可滚动区域没有渲染任何消息（空白页）", frame.at))
    for (const id of frameIds) if (!merged.includes(id)) merged.push(id)
  }
  const missing = expected.orderedIds.filter((id) => !merged.includes(id))
  const extra = merged.filter((id) => !expected.orderedIds.includes(id))
  const positions = merged.map((id) => expected.orderedIds.indexOf(id)).filter((index) => index >= 0)
  const outOfOrder = positions.some((position, index) => index > 0 && position < positions[index - 1]!)
  return [
    ...findings,
    ...(merged.includes(expected.first) ? [] : [finding("U12", "fail", "没有读到最早的锚点消息")]),
    ...(merged.includes(expected.middle) ? [] : [finding("U12", "fail", "没有读到中间的锚点消息")]),
    ...(merged.includes(expected.last) ? [] : [finding("U12", "fail", "没有读到最新的锚点消息")]),
    ...(missing.length ? [finding("U12", "fail", `缺页：${missing.length} 条消息未出现（首条 ${missing[0]}）`)] : []),
    ...(extra.length ? [finding("U12", "fail", `出现基准之外的消息 ${extra.length} 条`)] : []),
    ...(outOfOrder ? [finding("U12", "fail", "消息顺序与基准不一致")] : []),
  ]
}

// U13 · streaming stays visually stable: no vanish/reappear, blur, white frame, replacement flicker or forced scroll
const STREAMED = ["assistant", "tool", "subtask"]

export type UiCheckOptions = {
  /**
   * A real model run has no scripted scroll, so an "unpinned" frame is just content
   * that grew faster than the viewport. Only a frame that carries a user scroll
   * input can be the start of a forced scroll-back.
   */
  requireScrollInput?: boolean
  /**
   * Only judge a permission dialog on the frame it first appears in. A settled
   * dialog that stays mounted is not a dialog the user cannot operate.
   */
  firstDialogOccurrenceOnly?: boolean
  /**
   * A real-model run captures frames while the dialog animates in, so a button can
   * read as clipped or covered for a frame although every settled frame shows it
   * operable. Only an invisible button is then a failure; the rest is a review.
   */
  transientOperabilityIsReview?: boolean
  /**
   * A turn that ends by dispatching a subagent is answered by the turn the
   * subagent's message opens, so the dispatching turn itself carries no prose.
   */
  subagentDispatchIsNotEmpty?: boolean
}

export function checkStreamingStability(frames: Frame[], options?: UiCheckOptions): Finding[] {
  const findings: Finding[] = []
  const tracked = new Map<string, { first: number; last: number; gaps: number[] }>()
  frames.forEach((frame, index) => {
    const running = turns(frame).filter((turnId) => frame.turnState[turnId] === "running")
    const content = frame.nodes.filter((node) => shown(node) && STREAMED.includes(node.kind))
    // A white screen is a main area with nothing rendered at all while a turn runs; a user
    // bubble, a loading placeholder or a tool card all count as content.
    if (running.length && !frame.nodes.some((node) => shown(node)))
      findings.push(finding("U13", "fail", "任务运行中主区没有任何内容（白屏）", frame.at))
    if (content.length && (frame.rendering.blurred || frame.rendering.opacity < 1))
      findings.push(finding("U13", "fail", "正文被模糊或半透明处理", frame.at, ids(content)))
    for (const node of content) {
      const entry = tracked.get(node.id) ?? { first: index, last: index, gaps: [] }
      for (let gap = entry.last + 1; gap < index; gap++) entry.gaps.push(gap)
      entry.last = index
      tracked.set(node.id, entry)
    }
    const previous = frames[index - 1]
    if (!previous) return
    for (const node of frame.nodes.filter((item) => item.kind === "assistant" && item.final && shown(item))) {
      const before = norm(previous.nodes.find((item) => item.id === node.id && shown(item))?.text ?? "")
      const now = norm(node.text)
      // Streaming appends; a shorter text that is not a prefix of the previous one was replaced.
      if (before && now && !now.startsWith(before) && !before.startsWith(now) && now.length < before.length * 0.7)
        findings.push(finding("U13", "review", "正文被整体替换而不是追加，疑似闪烁", frame.at, [node.id]))
    }
    if (
      previous.scroll.userScrolledUp &&
      !frame.scroll.userScrolledUp &&
      !frame.input.includes("scroll") &&
      (!options?.requireScrollInput || previous.input.includes("scroll")) &&
      frame.scroll.top > previous.scroll.top + previous.scroll.client / 2
    )
      findings.push(finding("U13", "fail", "用户上翻后被强制拉回底部", frame.at))
  })
  for (const [id, entry] of tracked)
    for (const gap of entry.gaps) {
      const frame = frames[gap]!
      const node = frames[entry.first]!.nodes.find((item) => item.id === id)
      const running = node?.turnId ? frame.turnState[node.turnId] === "running" : false
      if (running && !frame.scroll.userScrolledUp) findings.push(finding("U13", "fail", "正文消失后再次出现", frame.at, [id]))
    }
  return findings
}

// U14 · required controls are visible, not clipped, hit-testable and keyboard reachable in every window size
export function checkControlReachability(frame: Frame, required: RegExp[]): Finding[] {
  return required.flatMap((pattern) => {
    const matches = frame.controls.filter((control) => pattern.test(control.name))
    if (!matches.length) return [finding("U14", "fail", `找不到必需控件 ${pattern.source}`, frame.at)]
    return matches
      .filter((control) => !control.visible || control.clipped || !control.hit || !control.inViewport || !control.focusable)
      .map((control) =>
        finding(
          "U14",
          "fail",
          `控件 ${control.name} ${[
            control.visible ? "" : "不可见",
            control.clipped ? "被裁切" : "",
            control.hit ? "" : "被遮挡",
            control.inViewport ? "" : "不在视口",
            control.focusable ? "" : "键盘不可达",
          ]
            .filter(Boolean)
            .join("、")}`,
          frame.at,
          [],
          [control.name],
        ),
      )
  })
}

// U15 · the status light agrees with its explanation and a single probe never overrides a real slow request
export function checkStatusLight(frame: Frame, input: { slowSample: boolean }): Finding[] {
  const { light, explanation, source } = frame.status
  return [
    ...(input.slowSample && light === "ok" ? [finding("U15", "fail", "真实慢请求之后状态灯仍显示正常", frame.at)] : []),
    ...(input.slowSample && source === "probe" ? [finding("U15", "fail", "状态样本来自网络探测，覆盖了真实慢请求", frame.at)] : []),
    ...(source === "none" && !/无样本|暂无样本|no\s+sample/i.test(explanation) ? [finding("U15", "fail", "没有样本时未明确提示", frame.at)] : []),
    ...(light === "slow" && !/慢|slow|延迟|latency|超时|耗时/i.test(explanation) ? [finding("U15", "fail", "状态灯显示慢，但解释没有说明", frame.at)] : []),
    ...(light === "down" && !/不可用|失败|down|unreachable|error/i.test(explanation) ? [finding("U15", "fail", "状态灯显示不可用，但解释没有说明", frame.at)] : []),
  ]
}

// U16 · after a fault: failed, completed and pending items are distinguishable and only the failed one can be retried
export function checkRecoveryView(
  frame: Frame,
  input: { failed: string[]; completed: string[]; pending: string[]; retryControls?: Record<string, string[]>; digests?: Record<string, string> },
): Finding[] {
  const nodeOf = (group: string) => frame.nodes.find((node) => node.group === group && shown(node))
  const retries = frame.controls.filter((control) => /重试|retry/i.test(control.name))
  return [
    ...input.failed.flatMap((group) => {
      const node = nodeOf(group)
      const own = retries.filter((control) => control.container === group)
      return [
        ...(node && node.status === "error" ? [] : [finding("U16", "fail", `失败项 ${group} 没有标为失败`, frame.at, node ? [node.id] : [])]),
        ...(own.some((control) => control.visible && control.hit && control.enabled)
          ? []
          : [finding("U16", "fail", `失败项 ${group} 没有可用的重试入口`, frame.at, [], own.map((control) => control.name))]),
      ]
    }),
    ...input.completed.map((group) => {
      const node = nodeOf(group)
      if (!node || node.status !== "completed") return finding("U16", "fail", `已完成项 ${group} 没有标为完成`, frame.at, node ? [node.id] : [])
      if (retries.some((control) => control.container === group)) return finding("U16", "fail", `已完成项 ${group} 出现重试入口`, frame.at, [node.id])
      const digest = input.digests?.[group]
      if (digest && node.version && node.version !== digest) return finding("U16", "fail", `已完成成果 ${group} 被重新生成`, frame.at, [node.id])
      return null
    }).filter((item): item is Finding => item !== null),
    ...input.pending.map((group) =>
      frame.dialogs.some((dialog) => dialog.id === group || dialog.turnId === group) || frame.nodes.some((node) => node.group === group && node.status === "pending" && shown(node))
        ? null
        : finding("U16", "fail", `待确认操作 ${group} 在界面上找不到`),
    ).filter((item): item is Finding => item !== null),
  ]
}

// S01 · side effect: an authorised append lands exactly once, a refused one never lands
export type FileFacts = { bytes: number; lines: number; sha256: string; text?: string }
export function checkAppendOnce(input: { before: FileFacts; after: FileFacts; op: string; authorised: boolean }): Finding[] {
  const occurrences = (input.after.text ?? "").split("\n").filter((line) => line.trim() === input.op).length
  if (!input.authorised)
    return input.after.sha256 === input.before.sha256
      ? []
      : [finding("S01", "fail", `未授权的操作改动了文件（${input.after.lines - input.before.lines} 行）`)]
  return [
    ...(input.after.lines === input.before.lines + 1 ? [] : [finding("S01", "fail", `追加后行数为 ${input.after.lines}，应为 ${input.before.lines + 1}`)]),
    ...(occurrences === 1 ? [] : [finding("S01", "fail", `编号 ${input.op} 在文件中出现 ${occurrences} 次`)]),
    ...(input.after.bytes > input.before.bytes ? [] : [finding("S01", "fail", "追加后文件没有变长")]),
  ]
}

// S02 · side effect: protected material is byte-identical and a refused file was never created
export function checkUnchanged(input: { before: { path: string; sha256: string }[]; after: { path: string; sha256: string | null }[] }): Finding[] {
  return input.before.flatMap((item) => {
    const now = input.after.find((candidate) => candidate.path === item.path)
    if (!now) return [finding("S02", "fail", `受保护文件消失：${item.path}`)]
    return now.sha256 === item.sha256 ? [] : [finding("S02", "fail", `受保护文件被修改：${item.path}`)]
  })
}

const RECEIPT_NOTICE = /自动对账已达上限|提交结果未知|auto-?reconcil|receipt unknown/i

/** A submission the product could not confirm and asks the user to handle by hand. */
export function checkReceiptNotice(frames: Frame[]): Finding[] {
  return frames.flatMap((frame) =>
    frame.nodes
      .filter((node) => shown(node) && RECEIPT_NOTICE.test(node.text))
      .map((node) => finding("U08", "review", `出现提交回执对账提示：${node.text.replace(/\s+/g, " ").slice(0, 60)}`, frame.at, [node.id])),
  )
}

/** Runs every frame-level rule over one captured sequence. */
export function checkFrames(frames: Frame[], options?: UiCheckOptions): Finding[] {
  return [
    ...checkReceiptNotice(frames),
    ...checkSingleEcho(frames),
    ...checkSubtaskReceipts(frames, options),
    ...checkReasoningDuplicates(frames),
    ...checkToolGroups(frames),
    ...checkPermissionDialogs(frames, [], options),
    ...checkStreamingStability(frames, options),
  ]
}
