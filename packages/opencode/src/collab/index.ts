// Agent 协作层(task 派发共享上下文,OCTO_COLLAB flag 闸门,默认关)。
//
// 一个会话树 = 一个协作域:根会话 ID 即协作域标识(与 octo-session-workdir 的
// 「一个会话树 = 一个工作区」同一约定,业界共识是子代理隔离上下文、不隔离文件系统)。
// 共享上下文落盘在:
//   <directory>/.octo/<根会话ID>/shared/
//     brief.md       协作简报(每次派发由服务端从 tasks/journal/根会话首条需求编译,幂等覆盖)
//     tasks.json     任务清单(服务端管理:task 派发自动登记,完成/失败自动更新)
//     journal.jsonl  追加式协作日志(dispatched/completed/failed/interrupted 各一行)
//     artifacts/     角色产物(collab_* 子代理写入,派发完成后过 front matter 轻量校验)
//
// Phase 1 假设串行派发(lead prompt 禁并行),journal/tasks 读改写不加锁。
// gitignore 依赖:.gitignore 的 `.octo/ses_*/` 行同时覆盖 shared/——若收紧为仅
// outputs/ 会静默漏掉 shared,勿动。
// 降级哲学(照 octo-session-workdir):本模块任何失败只 log,绝不阻断 task 派发主路径;
// flag 关闭时 task 工具行为与现状一致。

import { Clock, Context, Effect, Layer, Option, Schema, Semaphore } from "effect"
import path from "node:path"
import matter from "gray-matter"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { InstanceState } from "@/effect/instance-state"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import * as Log from "@opencode-ai/core/util/log"
import { NonNegativeInt } from "@/util/schema"
import { ARTIFACTS, MAX_TASKS_WITHOUT_CHECK, WARN_TASKS_WITHOUT_CHECK, type ArtifactSpec } from "./roles"

const log = Log.create({ service: "collab" })

// ---- Schemas ----

export const TaskStatus = Schema.Literals(["running", "completed", "failed", "interrupted"]).annotate({
  identifier: "CollabTaskStatus",
})
export type TaskStatus = Schema.Schema.Type<typeof TaskStatus>

// 执行计量(镜像 MessageV2.Assistant.tokens,NonNegativeInt 同源 import 保证同构;
// 注意 processor 的 usage 赋值是「最后一步的账面」,input 为扣除 cache 后净值)
export const Tokens = Schema.Struct({
  total: Schema.optional(NonNegativeInt),
  input: NonNegativeInt,
  output: NonNegativeInt,
  reasoning: NonNegativeInt,
  cache: Schema.Struct({ read: NonNegativeInt, write: NonNegativeInt }),
})
export type Tokens = Schema.Schema.Type<typeof Tokens>

// verdict 摘要(供事件/持久化免重读 verdict.md 即得路由信号)
export const VerdictSummary = Schema.Struct({
  pass: Schema.Boolean,
  issueCount: Schema.Number,
  stages: Schema.optional(Schema.Array(Schema.String)),
})
export type VerdictSummary = Schema.Schema.Type<typeof VerdictSummary>

export const ArtifactInfo = Schema.Struct({
  path: Schema.String,
  valid: Schema.Boolean,
  issues: Schema.Array(Schema.String),
  verdict: Schema.optional(VerdictSummary),
})
export type ArtifactInfo = Schema.Schema.Type<typeof ArtifactInfo>

export const TaskEntry = Schema.Struct({
  id: Schema.String, // 子会话 sessionID(= task_id,lead 复用的稳定键)
  agent: Schema.String,
  description: Schema.String,
  status: TaskStatus,
  attempts: Schema.Number,
  created: Schema.Number,
  updated: Schema.Number,
  summary: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  artifact: Schema.optional(ArtifactInfo),
  tokens: Schema.optional(Tokens),
})
export type TaskEntry = Schema.Schema.Type<typeof TaskEntry>

export const TaskFile = Schema.Struct({
  rootSessionID: Schema.String,
  tasks: Schema.Array(TaskEntry),
})
export type TaskFile = Schema.Schema.Type<typeof TaskFile>

export const JournalEntry = Schema.Struct({
  time: Schema.Number,
  type: Schema.Literals(["dispatched", "completed", "failed", "interrupted"]),
  taskID: Schema.String,
  agent: Schema.String,
  description: Schema.String,
  attempt: Schema.Number,
  summary: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  artifact: Schema.optional(ArtifactInfo),
  tokens: Schema.optional(Tokens),
})

// 协作信箱留言:角色给后续角色的横向信道,消费即清(下次该角色派发时注入其快照)
export const NoteEntry = Schema.Struct({
  time: Schema.Number,
  from: Schema.String,
  to: Schema.String,
  text: Schema.String,
})
export type NoteEntry = Schema.Schema.Type<typeof NoteEntry>

export class NoteError extends Schema.TaggedErrorClass<NoteError>()("CollabNoteError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason
  }
}
export type JournalEntry = Schema.Schema.Type<typeof JournalEntry>

// ---- Bus 事件(BusEvent.define 定义即注册,task.ts import 本模块即进 SSE registry;中断不发事件) ----

export const Event = {
  Dispatched: BusEvent.define(
    "collab.task.dispatched",
    Schema.Struct({
      rootSessionID: SessionID,
      sessionID: SessionID, // 派发方(lead)会话
      taskID: SessionID, // 子会话
      agent: Schema.String,
      description: Schema.String,
      attempt: Schema.Number,
    }),
  ),
  Completed: BusEvent.define(
    "collab.task.completed",
    Schema.Struct({
      rootSessionID: SessionID,
      sessionID: SessionID,
      taskID: SessionID,
      agent: Schema.String,
      description: Schema.String,
      attempt: Schema.Number,
      summary: Schema.optional(Schema.String),
      artifact: Schema.optional(ArtifactInfo),
      // 顶层消费通道:SSE 消费方一跳直达路由信号/计量,不必先判空 artifact
      verdict: Schema.optional(VerdictSummary),
      tokens: Schema.optional(Tokens),
    }),
  ),
  Failed: BusEvent.define(
    "collab.task.failed",
    Schema.Struct({
      rootSessionID: SessionID,
      sessionID: SessionID,
      taskID: SessionID,
      agent: Schema.String,
      description: Schema.String,
      attempt: Schema.Number,
      error: Schema.String,
    }),
  ),
}

// ---- Types ----

export type Workspace = {
  rootSessionID: SessionID
  directory: string
  sharedDir: string
  artifactsDir: string
  /** 拼进子会话 permission 的 edit allow pattern;与 write 工具 ask 时的相对路径形态精确对齐(见 tool/write.ts) */
  editPattern: string
}

export type Validation = { path: string; exists: boolean; valid: boolean; issues: string[]; verdict?: VerdictSummary }

export type Outcome =
  | { status: "completed"; summary?: string; validation?: Validation; tokens?: Tokens }
  | { status: "failed"; error: string }
  | { status: "interrupted" }

/** beginDispatch 结果:正常登记返回快照注入(带 attempt);refusal 存在 = 检查
 *  不变量硬闸触发(任务不登记、journal 不写,attempt/injection 为零值,
 *  task.ts 读 refusal 后本 task 拒绝执行);warning 为软提醒,随 task 返回注入。 */
export type DispatchResult = { attempt: number; injection: string; warning?: string; refusal?: string }

// ---- Service ----

export interface Interface {
  readonly prepare: (input: { sessionID: SessionID }) => Effect.Effect<Workspace | undefined>
  readonly beginDispatch: (input: {
    workspace: Workspace
    sessionID: SessionID
    taskID: SessionID
    agent: string
    description: string
  }) => Effect.Effect<DispatchResult, AppFileSystem.Error>
  readonly recordOutcome: (input: {
    workspace: Workspace
    sessionID: SessionID
    taskID: SessionID
    agent: string
    description: string
  } & Outcome) => Effect.Effect<void, AppFileSystem.Error>
  readonly validateArtifact: (input: {
    workspace: Workspace
    agent: string
    expected?: string[]
    /** 本轮派发时刻(task.ts 派发登记后捕获)。产物 mtime 必须晚于此,否则视为上一轮残留 */
    dispatchedAt?: number
  }) => Effect.Effect<Validation | undefined, AppFileSystem.Error>
  readonly appendNote: (input: {
    sessionID: SessionID
    from: string
    to: string
    text: string
  }) => Effect.Effect<NoteEntry, NoteError | AppFileSystem.Error>
  /** Level 1 信箱:task 返回时 lead 消费子代理给自己的留言(消费即清),
   *  使 lead 在每个 task 结果中立即看到子代理的反馈,而非等下次 dispatch */
  readonly claimLeadNotes: (input: { workspace: Workspace }) => Effect.Effect<NoteEntry[], AppFileSystem.Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Collab") {}

// ---- 常量与纯函数 ----

const MAX_PARENT_DEPTH = 8
const JOURNAL_TAIL = 10
const BRIEF_REQUIREMENT_MAX = 1500
const SUMMARY_MAX = 400
const SNAPSHOT_SUMMARY_MAX = 160
const NOTE_TEXT_MAX = 500

// —— 角色期望产物契约:单一事实源已迁移至 ./roles(四处名单派生/锚定,见该文件头注释)——

// 六个协作角色名(单一事实源 = ARTIFACTS 键)。供 prompt.ts 的 defer 桶豁免
// (collab 角色 write/edit 直传)等处按角色集合判断,避免名字前缀散落。
export { ARTIFACTS, ROLE_AGENTS } from "./roles"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

// verdict 摘要提取(纯函数):pass 非 boolean(缺省/yes/no 字符串)→ undefined
// (此时 checkVerdict 已产出格式 issue 走重试通道,摘要无意义);stages 去重非空才带
const verdictSummaryOf = (data: Record<string, unknown> | undefined): VerdictSummary | undefined => {
  if (!data || typeof data.pass !== "boolean") return undefined
  const issues = Array.isArray(data.issues) ? data.issues.filter(isRecord) : []
  const stages = [...new Set(issues.flatMap((item) => (typeof item.stage === "string" && item.stage.trim() ? [item.stage] : [])))]
  return { pass: data.pass, issueCount: issues.length, ...(stages.length > 0 ? { stages } : {}) }
}

// 「page-slug: <slug>」行宽容提取(合同由 octo_collab.txt 钉死单行格式):
// 行首锚定(容忍列表符号/引号/空白)与「冒号紧邻」是防误命中的两道闸——
// octo_collab.txt 自身「【本页信息】:page-slug、页面名」的冒号在 page-slug 之前,
// 两道闸都不命中;slug 限 [A-Za-z0-9_-](中文 slug 有意不兼容),容忍 .html 后缀
// 与全角冒号。多行命中去重。漏命中 → 调用方回退目录级校验,降级不误报。
const PAGE_SLUG_LINE =
  /(?:^|\n)[^\S\n]*(?:[-*•]\s*)?[`"']?page-slug[`"']?\s*[:：]\s*[`"']?([A-Za-z0-9_-]+?)(?:\.html?)?[`"']?(?=\s|$)/g

export const extractPageSlugs = (prompt: string): string[] => [
  ...new Set([...prompt.matchAll(PAGE_SLUG_LINE)].map((match) => match[1]!)),
]

// 根会话解析缓存:agent/directory/父子关系对一个会话不变,按 sessionID 缓存
// (照 octo-session-workdir 先例;sessionID 全进程唯一,跨实例共用安全)。
const roots = new Map<string, Workspace>()

// collab 域写锁:并行派发下 tasks.json/journal.jsonl/brief.md 的「读全量→改→整写」
// RMW 关键区串行化(丢更新防线)。key 用 sharedDir(内嵌全局唯一 sessionID,天然互异);
// 模块级、不清理(与 roots 同生命周期,域数量 = 进程内会话树数量,有界)。单 fiber 至多
// 持一把域锁、无嵌套获取 → 无死锁面;锁序恒为 task.ts 的 TASK_GATE → 本锁,无反向。
const domainLocks = new Map<string, Semaphore.Semaphore>()

function domainLock(sharedDir: string) {
  const hit = domainLocks.get(sharedDir)
  if (hit) return hit
  const next = Semaphore.makeUnsafe(1)
  domainLocks.set(sharedDir, next)
  return next
}

function sharedDirOf(directory: string, rootSessionID: string) {
  return path.join(directory, ".octo", rootSessionID, "shared")
}

function taskFilePath(sharedDir: string) {
  return path.join(sharedDir, "tasks.json")
}

function journalPath(sharedDir: string) {
  return path.join(sharedDir, "journal.jsonl")
}

function notesPath(sharedDir: string) {
  return path.join(sharedDir, "notes.jsonl")
}

function briefPath(sharedDir: string) {
  return path.join(sharedDir, "brief.md")
}

const truncate = (text: string, max: number) => (text.length > max ? text.slice(0, max) + "…" : text)

// throw→undefined 的同步解码容错(Option.liftThrowable 返回函数,这里直接求值)
const parseOrUndefined = <A>(f: () => A): A | undefined => Option.getOrUndefined(Option.liftThrowable(f)())

const iso = (time: number) => new Date(time).toISOString().slice(0, 16).replace("T", " ")

type Upsert = {
  id: string
  agent: string
  description: string
  status: TaskStatus
  attempts: number
  updated: number
  summary?: string
  error?: string
  artifact?: ArtifactInfo
  tokens?: Tokens
}

// 纯数据变换:同 id 条目就地更新(显式传 undefined = 清空该字段),新 id 追加条目。
// resume 语义 = 调用方先读旧 attempts + 1 再进来。
function upsertTask(file: TaskFile, next: Upsert): TaskFile {
  const tasks = file.tasks.some((task) => task.id === next.id)
    ? file.tasks.map((task) =>
        task.id === next.id
          ? {
              ...task,
              status: next.status,
              attempts: next.attempts,
              updated: next.updated,
              summary: next.summary,
              error: next.error,
              artifact: next.artifact,
              tokens: next.tokens,
            }
          : task,
      )
    : [
        ...file.tasks,
        {
          id: next.id,
          agent: next.agent,
          description: next.description,
          status: next.status,
          attempts: next.attempts,
          created: next.updated,
          updated: next.updated,
          summary: next.summary,
          error: next.error,
          artifact: next.artifact,
          tokens: next.tokens,
        },
      ]
  return { rootSessionID: file.rootSessionID, tasks }
}

function renderBrief(workspace: Workspace, file: TaskFile, requirement: string, now: number): string {
  const completed = file.tasks.filter((task) => task.status === "completed")
  return [
    "# 协作简报",
    `- 根会话: ${workspace.rootSessionID}`,
    `- 共享目录: ${workspace.sharedDir}`,
    `- 生成时间: ${iso(now)}`,
    "",
    "## 原始需求",
    requirement,
    "",
    "## 关键结论",
    completed.length === 0
      ? "暂无——尚未有完成的任务"
      : completed.map((task) => `- [${task.agent}] ${task.description}: ${task.summary ?? ""}`).join("\n"),
    "",
    "## 产物索引",
    completed
      .flatMap((task) =>
        task.artifact
          ? [
              `- ${path.relative(workspace.sharedDir, task.artifact.path)} — ${
                task.artifact.valid ? "校验通过" : `校验未通过: ${task.artifact.issues.join("; ")}`
              }`,
            ]
          : [],
      )
      .join("\n") || "暂无",
    "",
  ].join("\n")
}

function renderJournalLine(entry: JournalEntry): string {
  const head = `- ${iso(entry.time)}  ${entry.type}  ${entry.agent}  ${entry.description} (attempt ${entry.attempt})`
  const detail =
    entry.type === "completed"
      ? `: ${truncate(entry.summary ?? "", SNAPSHOT_SUMMARY_MAX)}`
      : entry.type === "failed"
        ? `: ${entry.error}`
        : ""
  return head + detail
}

function renderSnapshot(
  workspace: Workspace,
  brief: string,
  file: TaskFile,
  journalTail: JournalEntry[],
  spec?: ArtifactSpec,
  notes?: NoteEntry[],
): string {
  return [
    "<shared_context>",
    "以下为本协作的共享上下文快照(服务端注入,只读参考;以磁盘文件为准)。",
    "",
    "## 协作简报",
    brief,
    "",
    "## 任务清单",
    file.tasks.length === 0
      ? "(空)"
      : file.tasks.map((task) => `- [${task.status}] ${task.id}  ${task.agent}  ${task.description} (attempt ${task.attempts})`).join("\n"),
    "",
    `## 协作日志(最近 ${JOURNAL_TAIL} 条)`,
    journalTail.length === 0 ? "(空)" : journalTail.map(renderJournalLine).join("\n"),
    // 仅 notes 非空时渲染(无留言快照逐字节不变);留言阅后即焚,领取后即从文件删除
    ...(notes && notes.length > 0
      ? ["", "## 给你的留言(来自上游角色,阅后即焚)", ...notes.map((note) => `- ${iso(note.time)}  ${note.from}: ${note.text}`)]
      : []),
    "",
    "## 工作区约定",
    `- 共享目录(已授权直接读写): ${workspace.sharedDir}`,
    ...(spec?.kind === "htmldir"
      ? [
          `- 你的产物目录: ${path.join(workspace.artifactsDir, spec.dir)}`,
          "- 产物格式: 单文件 HTML、样式内联 <style>、无外链 script、无外部资源依赖",
        ]
      : spec?.kind === "markdown"
        ? [
            `- 你的产物文件: ${path.join(workspace.artifactsDir, spec.file)}`,
            "- 产物格式: Markdown + YAML front matter,必填字段 title、summary,正文非空",
          ]
        : [
            `- 你的产物必须写到: ${workspace.artifactsDir}`,
            "- 产物格式: Markdown + YAML front matter,必填字段 title、summary,正文非空",
          ]),
    "- brief.md / tasks.json / journal.jsonl / notes.jsonl 由服务端管理,禁止修改",
    "- write/edit 工具已直接可用,直接调用即可,无需先调 search_tools 搜索它们",
    "</shared_context>",
  ].join("\n")
}

// 产物轻量校验(纯函数):front matter 必填 title/summary 非空 + 正文非空;
// 返回解析出的 data 供角色专属 extra 复用,避免二次解析
function checkMarkdown(text: string): { issues: string[]; data: Record<string, unknown> | undefined } {
  const parsed = parseOrUndefined(() => matter(text))
  if (!parsed) return { issues: ["front matter 解析失败(非法 YAML)"], data: undefined }
  const data = parsed.data as Record<string, unknown>
  const issues = (["title", "summary"] as const).flatMap((key) =>
    typeof data[key] === "string" && (data[key] as string).trim().length > 0 ? [] : [`front matter 缺少必填字段: ${key}`],
  )
  return { issues: parsed.content.trim().length === 0 ? [...issues, "正文为空"] : issues, data }
}

// ---- Layer ----

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const sessions = yield* Session.Service
    const fs = yield* AppFileSystem.Service

    const readTaskFile = Effect.fn("Collab.readTaskFile")(function* (workspace: Workspace) {
      const text = yield* fs.readFileStringSafe(taskFilePath(workspace.sharedDir))
      const file = text
        ? parseOrUndefined(() => Schema.decodeUnknownSync(TaskFile)(JSON.parse(text)))
        : undefined
      if (!file) {
        if (text) log.warn("tasks.json 解析失败,按空清单重建", { path: taskFilePath(workspace.sharedDir) })
        return { rootSessionID: workspace.rootSessionID as string, tasks: [] }
      }
      return file
    })

    const readJournal = Effect.fn("Collab.readJournal")(function* (workspace: Workspace) {
      const text = yield* fs.readFileStringSafe(journalPath(workspace.sharedDir))
      if (!text) return [] as JournalEntry[]
      return text
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .flatMap((line) => {
          const entry = parseOrUndefined(() => Schema.decodeUnknownSync(JournalEntry)(JSON.parse(line)))
          return entry ? [entry] : []
        })
    })

    const appendJournal = Effect.fn("Collab.appendJournal")(function* (workspace: Workspace, entry: JournalEntry) {
      const existing = yield* readJournal(workspace)
      const lines = [...existing.map((item) => JSON.stringify(item)), JSON.stringify(entry)].join("\n") + "\n"
      yield* fs.writeWithDirs(journalPath(workspace.sharedDir), lines)
    })

    const compileBrief = Effect.fn("Collab.compileBrief")(function* (workspace: Workspace, file: TaskFile, now: number) {
      // messages() 返回最新在前;findLast 从尾部取 = 最旧的一条用户消息 = 协作原始需求
      const messages = yield* sessions.messages({ sessionID: workspace.rootSessionID })
      const firstUser = messages.findLast((message) => message.info.role === "user")
      const requirement = firstUser
        ? truncate(firstUser.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"), BRIEF_REQUIREMENT_MAX)
        : "暂无"
      return renderBrief(workspace, file, requirement, now)
    })

    const prepare = Effect.fn("Collab.prepare")(function* (input: { sessionID: SessionID }) {
      const cached = roots.get(input.sessionID)
      if (cached) return cached
      const session = yield* sessions
        .get(input.sessionID)
        .pipe(Effect.catchCause((cause) => Effect.logWarning("[collab] session 读取失败", { cause }).pipe(Effect.as(undefined))))
      if (!session?.directory) return undefined

      // 沿 parentID 上溯到会话树根(照 octo-session-workdir metaOf:超深/成环响亮失败并退化)
      let root = session
      let rootID: string = input.sessionID
      let depth = 0
      const seen = new Set<string>([input.sessionID])
      while (root.parentID) {
        const parentID = root.parentID
        if (seen.has(parentID) || depth >= MAX_PARENT_DEPTH) {
          log.error("根会话解析失败(成环/超深),退化为按当前会话取工作区", { sessionID: input.sessionID, depth })
          root = session
          rootID = input.sessionID
          break
        }
        seen.add(parentID)
        depth += 1
        const parent = yield* sessions
          .get(parentID)
          .pipe(Effect.catchCause((cause) => Effect.logWarning("[collab] parent 读取失败,以上溯到的会话为根", { cause }).pipe(Effect.as(undefined))))
        if (!parent?.directory) break
        root = parent
        rootID = parentID
      }

      const context = yield* InstanceState.context
      const shared = sharedDirOf(session.directory, rootID)
      const workspace: Workspace = {
        rootSessionID: SessionID.make(rootID),
        directory: session.directory,
        sharedDir: shared,
        // 产物直接放当前工作目录(项目根),用户立即可见;不再嵌 collab/ 子目录
        artifactsDir: session.directory,
        editPattern: path.relative(context.worktree, session.directory) + "/**",
      }
      roots.set(input.sessionID, workspace)
      return workspace
    })

    const beginDispatch = Effect.fn("Collab.beginDispatch")(function* (input: {
      workspace: Workspace
      sessionID: SessionID
      taskID: SessionID
      agent: string
      description: string
    }) {
      // 整段 RMW(tasks.json 读改写 + journal 追加 + brief 编译)同一临界区——锁一半
      // 等于没锁(journal 与 tasks 状态会错位)。withPermits 在所有出口(成功/
      // 失败/中断/缺陷)自动释放;临界区毫秒级,不阻塞分钟级子会话执行。
      return yield* domainLock(input.workspace.sharedDir).withPermits(1)(
        Effect.gen(function* () {
        // 检查不变量闸门(先于任何登记):距上次 collab_check 派发以来的不同任务数。
        // 硬闸超限 → 拒绝派发(任务不登记);软阈值 → warning 随结果返回,由
        // task.ts 注入 <collab_warning>(见 tool/task.ts)供 lead 知情。派发
        // check 本身永不触发(闸门的存在就是为了逼出 check);check 派发后计数
        // 从零重算,verdict 循环的新一轮计划不受旧账拖累。
        const journalBefore = yield* readJournal(input.workspace)
        const lastCheck = journalBefore.findLastIndex((entry) => entry.type === "dispatched" && entry.agent === "collab_check")
        const unchecked = new Set(
          journalBefore
            .slice(lastCheck + 1)
            .filter((entry) => entry.type === "dispatched")
            .map((entry) => entry.taskID),
        ).size
        if (input.agent !== "collab_check" && unchecked >= MAX_TASKS_WITHOUT_CHECK) {
          log.warn("dispatch refused: tasks without check exceeded budget", {
            sharedDir: input.workspace.sharedDir,
            agent: input.agent,
            unchecked,
          })
          return {
            attempt: 0,
            injection: "",
            refusal: `协作域距上次检查已派发 ${unchecked} 个不同任务,超过预算上限 ${MAX_TASKS_WITHOUT_CHECK}(与 lead 协议「总 task 数超过 12 需征得用户同意」同源,服务端兜底)。请先派 collab_check 检查现有产物,或用 question 向用户升级(继续返工/就此交付/终止)。`,
          }
        }
        const warning =
          input.agent !== "collab_check" && unchecked >= WARN_TASKS_WITHOUT_CHECK
            ? `协作域已连续派发 ${unchecked} 个任务未派检查——按计划自检「收尾必须有检查」,请在收尾前派 collab_check(检查范围 = 本计划全部产物)。`
            : undefined

        const now = yield* Clock.currentTimeMillis
        const file = yield* readTaskFile(input.workspace)
        const entry = file.tasks.findLast((task) => task.id === input.taskID)
        const attempt = (entry?.attempts ?? 0) + 1
        const updated = upsertTask(file, {
          id: input.taskID,
          agent: input.agent,
          description: input.description,
          status: "running",
          attempts: attempt,
          updated: now,
        })
        yield* fs.writeWithDirs(taskFilePath(input.workspace.sharedDir), JSON.stringify(updated, null, 2))
        yield* appendJournal(input.workspace, {
          time: now,
          type: "dispatched",
          taskID: input.taskID,
          agent: input.agent,
          description: input.description,
          attempt,
        })
        const brief = yield* compileBrief(input.workspace, updated, now)
        yield* fs.writeWithDirs(briefPath(input.workspace.sharedDir), brief)
        const journal = yield* readJournal(input.workspace)
        // 信箱领取(消费即清):必须在域锁临界区内(见 claimNotes 注释)
        const notes = yield* claimNotes(input.workspace, input.agent)
        const injection = renderSnapshot(input.workspace, brief, updated, journal.slice(-JOURNAL_TAIL), ARTIFACTS[input.agent], notes)
        yield* bus.publish(Event.Dispatched, {
          rootSessionID: input.workspace.rootSessionID,
          sessionID: input.sessionID,
          taskID: input.taskID,
          agent: input.agent,
          description: input.description,
          attempt,
        })
        return { attempt, injection, ...(warning ? { warning } : {}) }
        }),
      )
    })

    const recordOutcome = Effect.fn("Collab.recordOutcome")(function* (input: {
      workspace: Workspace
      sessionID: SessionID
      taskID: SessionID
      agent: string
      description: string
    } & Outcome) {
      // 同上:tasks.json + journal 的 RMW 与事件发布同一临界区。
      return yield* domainLock(input.workspace.sharedDir).withPermits(1)(
        Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const file = yield* readTaskFile(input.workspace)
        const entry = file.tasks.findLast((task) => task.id === input.taskID)
        const attempt = entry?.attempts ?? 1
        const summary = input.status === "completed" ? truncate(input.summary ?? "", SUMMARY_MAX) : undefined
        const artifact =
          input.status === "completed" && input.validation
            ? { path: input.validation.path, valid: input.validation.valid, issues: [...input.validation.issues], verdict: input.validation.verdict }
            : undefined
        const error = input.status === "failed" ? input.error : undefined
        const tokens = input.status === "completed" ? input.tokens : undefined
        const verdict = input.status === "completed" ? input.validation?.verdict : undefined
        const upsert = upsertTask(file, {
          id: input.taskID,
          agent: input.agent,
          description: input.description,
          status: input.status,
          attempts: attempt,
          updated: now,
          summary,
          error,
          artifact,
          tokens,
        })
        yield* fs.writeWithDirs(taskFilePath(input.workspace.sharedDir), JSON.stringify(upsert, null, 2))
        yield* appendJournal(input.workspace, {
          time: now,
          type: input.status,
          taskID: input.taskID,
          agent: input.agent,
          description: input.description,
          attempt,
          summary,
          error,
          artifact,
          tokens,
        })
        if (input.status === "completed") {
          yield* bus.publish(Event.Completed, {
            rootSessionID: input.workspace.rootSessionID,
            sessionID: input.sessionID,
            taskID: input.taskID,
            agent: input.agent,
            description: input.description,
            attempt,
            summary,
            artifact,
            verdict,
            tokens,
          })
        }
        if (input.status === "failed") {
          yield* bus.publish(Event.Failed, {
            rootSessionID: input.workspace.rootSessionID,
            sessionID: input.sessionID,
            taskID: input.taskID,
            agent: input.agent,
            description: input.description,
            attempt,
            error: input.error,
          })
        }
        }),
      )
    })
    const checkHtmlDir = Effect.fn("Collab.checkHtmlDir")(function* (
      workspace: Workspace,
      dir: string,
      expected?: string[],
      dispatchedAt?: number,
    ) {
      const dirpath = path.join(workspace.artifactsDir, dir)
      // isDir 而非 existsSafe:防 agent 把 pages 写成同名文件(readdir 会 ENOTDIR 掉进
      // 错误通道被 collabSafe 吞掉,拿不到 <task_validation> 反馈)
      if (!(yield* fs.isDir(dirpath))) {
        return { path: dirpath, exists: false, valid: false, issues: [`目录不存在: ${dirpath}`] }
      }
      const files = (yield* fs.readDirectoryEntries(dirpath)).filter(
        (entry) => entry.type === "file" && entry.name.endsWith(".html"),
      )
      const texts = yield* Effect.forEach(files, (entry) => fs.readFileStringSafe(path.join(dirpath, entry.name)))
      // 内容级核对(lead 派单时声明了期望页):只查期望页存在且非空——
      // 目录里其他文件是并行页的产物,不校验不误报
      if (expected && expected.length > 0) {
        const issues = expected.flatMap((slug) => {
          const name = `${slug}.html`
          const index = files.findIndex((entry) => entry.name === name)
          if (index === -1) return [`期望的页面文件缺失: ${name}(${dirpath})`]
          return (texts[index] ?? "").trim().length > 0 ? [] : [`期望的页面文件为空: ${name}(${dirpath})`]
        })
        // 陈旧产物防线(2026-12-07 E2E 教训:旧文件骗过存在性校验,journal 报 valid:true
        // 但本轮子代理零产出):期望页的 mtime 必须晚于本轮派发时间。只判本任务声明
        // 的期望页——并行页任务各查各的,不会互相误伤。
        if (dispatchedAt !== undefined) {
          const stale = yield* Effect.forEach(expected, (slug) =>
            Effect.gen(function* () {
              const name = `${slug}.html`
              if (!files.some((entry) => entry.name === name)) return [] as string[]
              const mtime = yield* fs.mtimeMs(path.join(dirpath, name))
              return mtime !== undefined && mtime <= dispatchedAt
                ? [`期望页面未在本轮任务期间更新(mtime 早于派发时间,疑似上一轮残留): ${name}(${dirpath})`]
                : []
            }),
          )
          issues.push(...stale.flat())
        }
        return { path: dirpath, exists: true, valid: issues.length === 0, issues }
      }
      // 回退:期望未声明/未命中标记 → 目录级形态校验(现状语义逐字节保留;
      // 不加 mtime 判定——目录里并行页/历史页混杂,无法归属到本任务,判了必误报)
      if (files.length === 0) {
        return { path: dirpath, exists: true, valid: false, issues: [`目录下没有 .html 文件: ${dirpath}`] }
      }
      const nonEmpty = texts.some((text) => text && text.trim().length > 0)
      return nonEmpty
        ? { path: dirpath, exists: true, valid: true, issues: [] }
        : { path: dirpath, exists: true, valid: false, issues: [`.html 文件均为空: ${dirpath}`] }
    })

    // 信箱读取(无锁):坏行静默丢弃(照 readJournal);只供 claimNotes 与
    // appendNote 的临界区内部使用
    const readNotes = Effect.fn("Collab.readNotes")(function* (workspace: Workspace) {
      const text = yield* fs.readFileStringSafe(notesPath(workspace.sharedDir))
      if (!text) return [] as NoteEntry[]
      return text
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .flatMap((line) => {
          const entry = parseOrUndefined(() => Schema.decodeUnknownSync(NoteEntry)(JSON.parse(line)))
          return entry ? [entry] : []
        })
    })

    // 信箱领取(消费即清)。**绝不能自带域锁**——Semaphore(1) 非重入,beginDispatch
    // 临界区内嵌套 acquire 同一把锁 = 同 fiber 自死锁;互斥完全由「仅在
    // beginDispatch 的域锁临界区内被调用」获得,此约束勿破坏。
    const claimNotes = Effect.fn("Collab.claimNotes")(function* (workspace: Workspace, agent: string) {
      const entries = yield* readNotes(workspace)
      const mine = entries.filter((entry) => entry.to === agent)
      if (mine.length === 0) return [] as NoteEntry[]
      const rest = entries.filter((entry) => entry.to !== agent)
      yield* fs.writeWithDirs(
        notesPath(workspace.sharedDir),
        rest.map((item) => JSON.stringify(item)).join("\n") + (rest.length > 0 ? "\n" : ""),
      )
      return mine
    })

    // 信箱投递(自带域锁,只在 collab_note 工具调用路径,绝不在任何临界区内):
    // to 白名单 = ARTIFACTS 键(六角色,单一事实源;typo 即时报错而非静默丢失)
    const appendNote = Effect.fn("Collab.appendNote")(function* (input: {
      sessionID: SessionID
      from: string
      to: string
      text: string
    }) {
      // 白名单 = 六角色 + lead(octo_collab):子代理可以给 lead 留言,
      // lead 在 task 返回时消费(claimLeadNotes,Level 1 信箱)
      if (!(input.to in ARTIFACTS) && input.to !== "octo_collab") {
        return yield* new NoteError({
          reason: `留言目标 ${input.to} 不是协作角色,可选: ${Object.keys(ARTIFACTS).join(" / ")}`,
        })
      }
      const workspace = yield* prepare({ sessionID: input.sessionID })
      if (!workspace) {
        return yield* new NoteError({ reason: "本会话未解析到协作域,无法投递留言" })
      }
      const entry: NoteEntry = {
        time: yield* Clock.currentTimeMillis,
        from: input.from,
        to: input.to,
        text: truncate(input.text, NOTE_TEXT_MAX),
      }
      yield* domainLock(workspace.sharedDir).withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* readNotes(workspace)
          const lines = [...existing.map((item) => JSON.stringify(item)), JSON.stringify(entry)].join("\n") + "\n"
          yield* fs.writeWithDirs(notesPath(workspace.sharedDir), lines)
        }),
      )
      return entry
    })

    const validateArtifact = Effect.fn("Collab.validateArtifact")(function* (input: {
      workspace: Workspace
      agent: string
      expected?: string[]
      dispatchedAt?: number
    }) {
      const spec = ARTIFACTS[input.agent]
      if (!spec) return undefined
      // 读校验也罩域锁:并发写交错时可能读到半写文件造成假阴性
      return yield* domainLock(input.workspace.sharedDir).withPermits(1)(
        Effect.gen(function* () {
          if (spec.kind === "htmldir")
            return yield* checkHtmlDir(input.workspace, spec.dir, input.expected, input.dispatchedAt)
          const filepath = path.join(input.workspace.artifactsDir, spec.file)
          if (!(yield* fs.existsSafe(filepath))) {
            return { path: filepath, exists: false, valid: false, issues: [`文件不存在: ${filepath}`] }
          }
          // 陈旧产物防线(2026-12-07 E2E 教训):文件存在但 mtime 不晚于本轮派发时间 =
          // 本轮子代理未产出,命中的是上一轮/上一项目的残留文件,旧文件曾骗过纯
          // 存在性校验(journal 报 valid:true 实则零产出)。只判本任务自己的产物;
          // spec.requires 伴随件是上游阶段产物、mtime 必然早于派发,不在防线内。
          // mtime 查不到(stat 竞态)按「无法判定」处理,不报陈旧。
          const stale: string[] = []
          if (input.dispatchedAt !== undefined) {
            const mtime = yield* fs.mtimeMs(filepath)
            if (mtime !== undefined && mtime <= input.dispatchedAt)
              stale.push(`产物未在本轮任务期间更新(mtime 早于派发时间,疑似上一轮残留): ${filepath}`)
          }
          const text = yield* fs.readFileStringSafe(filepath)
          const checked = text ? checkMarkdown(text) : undefined
          const extra = checked?.data && spec.extra ? spec.extra(checked.data) : []
          const missing = yield* Effect.forEach(spec.requires ?? [], (name) =>
            Effect.map(fs.readFileStringSafe(path.join(input.workspace.artifactsDir, name)), (content) =>
              content?.trim() ? [] : [`伴随产物缺失或为空: ${name}`],
            ),
          )
          const issues = [...(checked?.issues ?? ["文件读取失败"]), ...extra, ...missing.flat(), ...stale]
          // verdict 摘要:从 checkMarkdown 已解析的 data 顺路摘出,零新增 IO
          const verdict = spec.verdict && checked?.data ? verdictSummaryOf(checked.data) : undefined
          return { path: filepath, exists: true, valid: issues.length === 0, issues, verdict }
        }),
      )
    })

    // Level 1 信箱:lead 在 task 返回时消费子代理给自己的留言(octo_collab)。
    // 自带域锁(task.ts 完成路径调用,不在任何临界区内);复用 claimNotes 的
    // 内部逻辑但独立锁,因为 task.ts 的调用时机在 beginDispatch 临界区之外。
    const claimLeadNotes = Effect.fn("Collab.claimLeadNotes")(function* (input: { workspace: Workspace }) {
      return yield* domainLock(input.workspace.sharedDir).withPermits(1)(
        Effect.gen(function* () {
          const entries = yield* readNotes(input.workspace)
          const mine = entries.filter((entry) => entry.to === "octo_collab")
          if (mine.length === 0) return [] as NoteEntry[]
          const rest = entries.filter((entry) => entry.to !== "octo_collab")
          yield* fs.writeWithDirs(
            notesPath(input.workspace.sharedDir),
            rest.map((item) => JSON.stringify(item)).join("\n") + (rest.length > 0 ? "\n" : ""),
          )
          return mine
        }),
      )
    })

    return Service.of({ prepare, beginDispatch, recordOutcome, validateArtifact, appendNote, claimLeadNotes })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer), Layer.provide(AppFileSystem.defaultLayer))

export * as Collab from "."
