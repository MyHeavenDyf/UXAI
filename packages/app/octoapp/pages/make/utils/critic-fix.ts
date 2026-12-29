// SPEC-DES-014:在 DMG 评审报告里勾选问题,在修改稿上修改,由用户选择是否采用。
// 本文件只放不依赖界面的部分(路径、消息校验、权限、提示词、卡片状态判定),便于单测;
// 流程编排在 critic-fix-launch.ts,接线在 make/index.tsx,界面在 components/critic-fix-*.tsx。
// 消息格式:SPEC-DES-011 §4(contract.md)。

import { CRITIC_DIR, CRITIC_SNAPSHOT_PREFIX, fileNameOf, stamp, type CriticLoad } from "./critic-review"

/** 修改代理名(packages/opencode/src/agent/agent.ts) */
export const CRITIC_FIX_AGENT = "octo_critic_fix"
/** 修改稿文件名前缀:<页面目录>/.critic-fix-<时间>-<原文件名>。与原页面同目录,相对引用照常可用;
 *  以 .critic- 开头,isCriticPath 能识别 */
export const CRITIC_FIX_PREFIX = ".critic-fix-"

/** 一个要用户选的做法;options 至少 2 个,第一个是默认做法 */
export type CriticFixChoice = { question: string; options: string[] }

export type CriticFixItem = {
  id: string
  /** 报告里的「第 N 条」 */
  no: number
  severity: string
  group: string
  title: string
  /** 有几种做法可选时才有(skill 1.3.0 起);确认后换成 answers,不随元数据保存 */
  choices?: CriticFixChoice[]
  /** 用户在确认面板里选定的做法 */
  answers?: Array<{ question: string; answer: string }>
}

/** 写在修改指令那个文本 part 的 metadata.criticFix 上 */
export type CriticFixMeta = {
  /** 创建它的修改会话。分支主对话会整体复制修改会话,副本的会话 id 与它不符 → 卡片只读 */
  owner: string
  source: string
  draft: string
  report: string
  items: CriticFixItem[]
  /** 修改稿拷贝时的内容哈希(= 修改前的原页面) */
  sourceHash: string
}

export const normalizePath = (filePath: string) => filePath.replace(/\\/g, "/")

// ── 路径 ──────────────────────────────────────────────────────────────────

export type CriticReportPlace = {
  /** 本次评审的输出目录 <页面目录>/.critic/<页面名>-<时间> */
  outputDir: string
  /** 原页面路径(不含扩展名);扩展名不在目录名里,由调用方看哪个文件存在 */
  sourceBase: string
  /** 评审快照路径(不含扩展名) */
  snapshotBase: string
}

/** 由报告路径推出原页面与快照,criticSnapshotPaths 的反向。不是评审目录下的文件返回 undefined */
export function placeOfReport(reportPath: string): CriticReportPlace | undefined {
  const m = normalizePath(reportPath).match(/^(.*\/)\.critic\/([^/]+)-(\d{8}-\d{6})\//)
  if (!m) return undefined
  const [, dir, base, time] = m
  return {
    outputDir: `${dir}${CRITIC_DIR}/${base}-${time}`,
    sourceBase: dir + base,
    snapshotBase: `${dir}${CRITIC_SNAPSHOT_PREFIX}${time}-${base}`,
  }
}

/** 原页面是哪个文件:扩展名不在目录名里,以评审快照的扩展名为准(同目录可能同时有 a.html 和 a.htm);
 *  快照已不在时取存在的那个 */
export async function findReportSource(
  place: CriticReportPlace,
  exists: (filePath: string) => Promise<boolean>,
): Promise<{ source: string; snapshot: string } | undefined> {
  const all = [".html", ".htm"].map((ext) => ({ source: place.sourceBase + ext, snapshot: place.snapshotBase + ext }))
  for (const c of all) if (await exists(c.snapshot)) return (await exists(c.source)) ? c : undefined
  for (const c of all) if (await exists(c.source)) return c
  return undefined
}

/** 报告、修改稿的时间都取自文件名(同一格式,可以直接比较) */
const stampOfReport = (report: string) => normalizePath(report).match(/\/\.critic\/[^/]+-(\d{8}-\d{6})\//)?.[1] ?? ""
const stampOfDraft = (draft: string) => fileNameOf(draft).match(/^\.critic-fix-(\d{8}-\d{6})-/)?.[1] ?? ""

/** 由快照路径推出这次评审的输出目录,用来把报告对应到评审会话 */
export function outputDirOfSnapshot(snapshotPath: string): string | undefined {
  const m = normalizePath(snapshotPath).match(/^(.*\/)\.critic-(\d{8}-\d{6})-([^/]+)$/)
  if (!m) return undefined
  const [, dir, time, fileName] = m
  return `${dir}${CRITIC_DIR}/${fileName.replace(/\.[^.]+$/, "")}-${time}`
}

export function fixDraftPath(source: string, now: Date) {
  const normalized = normalizePath(source)
  const cut = normalized.lastIndexOf("/") + 1
  return `${normalized.slice(0, cut)}${CRITIC_FIX_PREFIX}${stamp(now)}-${normalized.slice(cut)}`
}

/** 删除前的保险:只认修改稿的文件名 */
export function isFixDraftPath(filePath: string) {
  return /^\.critic-fix-\d{8}-\d{6}-./.test(fileNameOf(filePath))
}

/** HTML 由源码编译生成的页面类型:改了会在下次编译时被覆盖。没有数据文件时它们的关联文件也只有 HTML
 *  自身,只看关联文件会误放行 */
const COMPILED_SUBTYPES = new Set(["components", "page", "gts", "gts-ep", "3d"])

/** 页面内容是否都在 HTML 里、且能记历史版本。files 为该类型的关联文件(onHistoryTrigger),
 *  没有历史版本功能的类型(shadcn)为空:采用后无法回退,同样不支持 */
export function isFixablePage(subtype: string | undefined, files: readonly string[] | null | undefined) {
  if (subtype && COMPILED_SUBTYPES.has(subtype)) return false
  return files?.length === 1 && files[0] === "."
}

// ── 消息 ──────────────────────────────────────────────────────────────────

export type CriticFixReason = "busy" | "no-source" | "unsupported" | "failed"

/** 同一页面的修改让这份报告暂时(或不再)能用:正在修改 / 等用户决定是否采用 / 已采用,报告对应的是旧页面 */
export type CriticFixLock = "modifying" | "pending" | "stale"

export type CriticFixAck = {
  status: "received" | "started" | "cancelled" | "rejected"
  reason?: CriticFixReason
  lock?: CriticFixLock
  message?: string
}

export type CriticFixRequest = { requestId: string; items: CriticFixItem[]; instructions: string }

/** 选项格式不对的只丢掉选项,不影响这一条的修改 */
function parseChoices(raw: unknown): CriticFixChoice[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((c: { question?: unknown; options?: unknown } | null) => {
    const options = Array.isArray(c?.options)
      ? c.options.filter((o): o is string => typeof o === "string" && !!o.trim())
      : []
    return options.length > 1 ? [{ question: String(c?.question ?? ""), options }] : []
  })
}

/** 校验报告发来的 od:critic-fix;字段缺失或类型不对返回 undefined */
export function parseFixRequest(data: unknown): CriticFixRequest | undefined {
  const d = data as Record<string, unknown> | null
  if (!d || typeof d.requestId !== "string" || !d.requestId) return undefined
  if (typeof d.instructions !== "string" || !d.instructions.trim()) return undefined
  if (!Array.isArray(d.items) || d.items.length === 0) return undefined
  const items: CriticFixItem[] = []
  for (const raw of d.items as Array<Record<string, unknown> | null>) {
    if (!raw || typeof raw.title !== "string") return undefined
    const choices = parseChoices(raw.choices)
    items.push({
      ...(choices.length > 0 ? { choices } : {}),
      id: String(raw.id ?? ""),
      no: Number(raw.no) || 0,
      severity: String(raw.severity ?? ""),
      group: String(raw.group ?? ""),
      title: raw.title,
    })
  }
  return { requestId: d.requestId, items, instructions: d.instructions }
}

/** 评审报告的打招呼能不能给 fix;不能时附给用户看的原因 */
export type CriticFixSupport =
  | { ok: true; source: string; snapshot?: string }
  | { ok: false; reason: "no-source" | "unsupported" | "busy"; message: string }

export const FIX_MESSAGE = {
  multiPage: "多页报告暂不支持在 Octo 里修改",
  noSource: "找不到被评审的原页面，无法在 Octo 里修改",
  unsupported: "此类页面暂不支持在 Octo 里修改",
  reviewing: "评审完成后可以在这里选择问题修改",
  running: "这个页面正在修改，完成后再试",
  pending: "上一次修改已完成，请先在左侧对话中确认是否采用",
  stale: "页面已更新，请重新评审",
  confirming: "请先在 Octo 中处理已打开的修改确认",
  loading: "修改记录正在加载，请稍后再试",
  unknown: "暂时无法确认上一次修改是否已结束，请稍后再试",
} as const

// ── 一轮一轮改(SPEC-DES-014 §10):上一次修改没处理完不能开始下一次;采用后旧报告不能再用 ──────────

type FixEntryLike = { meta: Pick<CriticFixMeta, "source" | "draft">; state: Pick<CriticFixState, "kind"> }

/** 这个页面有没有正在进行、或等用户决定的修改 */
export function fixLockOfPage(source: string, entries: readonly FixEntryLike[]): "modifying" | "pending" | undefined {
  const key = normalizePath(source)
  const kinds = entries.filter((e) => normalizePath(e.meta.source) === key).map((e) => e.state.kind)
  if (kinds.includes("running")) return "modifying"
  if (kinds.includes("pending")) return "pending"
  return undefined
}

/** 这份报告现在处于哪个阶段;undefined 表示可以修改。采用过晚于它的修改,它对应的就是旧页面 */
export function fixLockOfReport(
  report: string,
  source: string,
  entries: readonly FixEntryLike[],
): CriticFixLock | undefined {
  const lock = fixLockOfPage(source, entries)
  if (lock) return lock
  const key = normalizePath(source)
  const time = stampOfReport(report)
  return entries.some(
    (e) => e.state.kind === "adopted" && normalizePath(e.meta.source) === key && stampOfDraft(e.meta.draft) > time,
  )
    ? "stale"
    : undefined
}

export const FIX_LOCK_MESSAGE: Record<CriticFixLock, string> = {
  modifying: FIX_MESSAGE.running,
  pending: FIX_MESSAGE.pending,
  stale: FIX_MESSAGE.stale,
}

// ── 确认面板 ───────────────────────────────────────────────────────────────

export function severityLabel(severity: string) {
  if (severity === "P1") return "严重问题"
  if (severity === "P2") return "一般问题"
  return ""
}

/** 要用户选做法的单独列在前面 */
export function groupFixItems(items: readonly CriticFixItem[]) {
  return [
    { key: "choose", label: "需要选择做法", items: items.filter((i) => i.choices?.length) },
    { key: "plain", label: "直接修改", items: items.filter((i) => !i.choices?.length) },
  ].filter((g) => g.items.length > 0)
}

/** 用户的一次选择:选项下标,或「其他」里填的文字 */
export type CriticFixPick = { option: number } | { other: string }

/** 把选择落成文字。没有选过、或选了「其他」但没填的,按第一种做法 */
export function answerFixItems(
  items: readonly CriticFixItem[],
  pick: (item: CriticFixItem, choice: number) => CriticFixPick | undefined,
): CriticFixItem[] {
  return items.map(({ choices, ...item }) => {
    if (!choices?.length) return item
    const answers = choices.map((choice, index) => {
      const picked = pick({ ...item, choices }, index)
      const answer = !picked ? "" : "other" in picked ? picked.other.trim() : (choice.options[picked.option] ?? "")
      return { question: choice.question, answer: answer || choice.options[0]! }
    })
    return { ...item, answers }
  })
}

// ── 修改会话 ───────────────────────────────────────────────────────────────

const TITLE_PREFIX = "DMG 修改 · "

export function criticFixSessionTitle(source: string) {
  return TITLE_PREFIX + fileNameOf(source)
}

export function fileNameFromFixTitle(title: string | undefined) {
  return title?.startsWith(TITLE_PREFIX) ? title.slice(TITLE_PREFIX.length).trim() : ""
}

/** 建会话时带上:文件工具只能写这一份修改稿。规则按顺序后者优先,且排在代理自身规则之后;
 *  路径是相对 worktree 的(非 git 目录时为长相对路径 / 绝对路径),两条覆盖有无目录前缀 */
export function fixPermission(draft: string) {
  const name = fileNameOf(draft)
  return [
    { permission: "edit", pattern: "*", action: "deny" as const },
    { permission: "edit", pattern: `*/${name}`, action: "allow" as const },
    { permission: "edit", pattern: name, action: "allow" as const },
  ]
}

export function fixIntro(draft: string, items: readonly CriticFixItem[]) {
  const answers = items.flatMap((item) =>
    (item.answers ?? []).map((a) => `- 第 ${item.no} 条${a.question ? `（${a.question}）` : ""}：${a.answer}`),
  )
  return [
    `要修改的文件：${draft}`,
    "这是原页面的修改稿。只修改这一个文件，改完由用户对照后决定是否采用。",
    ...(answers.length > 0 ? ["", "用户选择的做法（与下面的清单不一致时，以这里为准）：", ...answers, ""] : []),
    "下面是用户选中的修改指令清单：",
    "",
  ].join("\n")
}

type PartLike = { type: string; text?: string; metadata?: Record<string, unknown> }

/** 从修改会话第一条用户消息里取回元数据与修改指令(重新修改时用) */
export function readFixRecord(
  parts: readonly PartLike[] | undefined,
): { meta: CriticFixMeta; instructions: string } | undefined {
  for (const p of parts ?? []) {
    const meta = p.metadata?.criticFix as CriticFixMeta | undefined
    if (meta?.source && meta.draft && meta.owner) return { meta, instructions: p.text ?? "" }
  }
  return undefined
}

// ── 卡片状态 ───────────────────────────────────────────────────────────────

type MessageLike = {
  role: string
  time: { created?: number; completed?: number }
  error?: { name?: string; data?: { message?: string } } | null
  finish?: string
}

export type CriticFixDecision = "adopted" | "discarded"

/** 修改稿与原页面当前内容的哈希,null 表示文件不存在 */
export type CriticFixFiles = { draft: string | null; source: string | null }

export type CriticFixState =
  | { kind: "loading" }
  | { kind: "loadFailed" }
  | { kind: "readonly" }
  | { kind: "running" }
  | { kind: "adopted" }
  | { kind: "discarded" }
  | { kind: "handled" }
  | { kind: "failed"; reason: string }
  | { kind: "unchanged" }
  | { kind: "pending" }

/** 没有正常收尾:中断(finish 缺失 / tool-calls / unknown),或回复超过长度上限(改到一半) */
const UNFINISHED = new Set(["tool-calls", "unknown"])

function failureOf(messages: readonly MessageLike[], startError?: string): string | undefined {
  const last = messages.filter((m) => m.role === "assistant").at(-1)
  if (!last) return startError || "修改未能开始"
  if (last.error?.name === "MessageAbortedError") return "已中止"
  if (last.error) return last.error.data?.message || last.error.name || "修改出错"
  if (last.finish === "length") return "回复超过长度上限，修改没有完成"
  if (typeof last.time.completed !== "number" || !last.finish || UNFINISHED.has(last.finish)) return "修改已中断"
  return undefined
}

/** 按顺序判断,先命中先用(SPEC-DES-014 §4.5) */
export function deriveFixState(input: {
  sessionID: string
  load?: CriticLoad
  status?: string
  starting?: boolean
  startError?: string
  meta?: CriticFixMeta
  decision?: CriticFixDecision
  /** 未传表示还没读过文件 */
  files?: CriticFixFiles
  messages: readonly MessageLike[]
}): CriticFixState {
  if (input.load === "loading") return { kind: "loading" }
  if (input.load === "failed") return { kind: "loadFailed" }
  const { meta, files } = input
  if (meta && meta.owner !== input.sessionID) return { kind: "readonly" }
  if (input.status === "busy" || input.status === "retry" || input.starting) return { kind: "running" }
  if (input.decision) return { kind: input.decision }
  if (!meta) return { kind: "failed", reason: failureOf(input.messages, input.startError) ?? "修改记录不完整" }
  if (!files) return { kind: "loading" }
  // 写回后、删除修改稿前退出了应用:修改稿还在,但与原页面当前内容相同,且与修改前不同
  if (files.draft !== null && files.draft === files.source && files.draft !== meta.sourceHash)
    return { kind: "adopted" }
  if (files.draft === null) return { kind: "handled" }
  const failure = failureOf(input.messages, input.startError)
  if (failure) return { kind: "failed", reason: failure }
  if (files.draft === meta.sourceHash) return { kind: "unchanged" }
  return { kind: "pending" }
}

// ── 本地记录:修改会话 id → 元数据与用户的选择 ─────────────────────────────

const RECORDS_KEY = "octo:make:critic-fixes"
const RECORDS_MAX = 200

export type CriticFixRecord = {
  meta: CriticFixMeta
  decision?: CriticFixDecision
  /** 只在会话里还没有消息时保存(发送就失败时「重新修改」靠它),开始后去掉,避免占满 localStorage */
  instructions?: string
  /** 发起失败的报错原文。会话里没有回复,刷新后只能从这里取 */
  startError?: string
}

type RecordStore = Pick<Storage, "getItem" | "setItem">

function storage(): RecordStore | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function readFixRecords(store = storage()): Record<string, CriticFixRecord> {
  try {
    const list = JSON.parse(store?.getItem(RECORDS_KEY) ?? "[]") as Array<[string, CriticFixRecord]>
    return Object.fromEntries(list.filter((e) => Array.isArray(e) && !!e[1]?.meta?.draft))
  } catch {
    return {}
  }
}

/** 返回写入后的全部记录。known 是内存里已有的记录:之前写不进去(配额满等)的只在内存里,要并进来,
 *  否则下一次保存会把它们丢掉 */
export function saveFixRecord(
  id: string,
  record: CriticFixRecord,
  known: Record<string, CriticFixRecord> = {},
  store = storage(),
) {
  const list = Object.entries(readFixRecords(store)).filter(([key]) => key !== id)
  list.push([id, record])
  const kept = list.slice(-RECORDS_MAX)
  try {
    store?.setItem(RECORDS_KEY, JSON.stringify(kept))
  } catch {
    // 写不进去只影响重启后的显示,不阻断修改
  }
  return { ...Object.fromEntries(kept), ...known, [id]: record }
}
